/**
 * Fills one company with a realistic demo history: a footwear shop's catalog
 * and about ten weeks of trading (opening stock, deliveries, sales, returns,
 * transfers, stock counts), ending with the loose ends a real shop has on any
 * morning: orders awaiting delivery, sales awaiting fulfilment, drafts, and
 * shelves running low.
 *
 *   pnpm --filter @stocker/api seed:dev-company -- DEMO Demo Footwear
 *   pnpm --filter @stocker/api seed:demo -- DEMO
 *   pnpm --filter @stocker/api seed:demo -- DEMO --dry-run    # plans and reports, writes nothing
 *
 * HOW. The whole history is planned in memory first, against a simulated stock
 * count, so it never asks a service for something it would refuse (a sale of
 * stock that is not there, a receipt beyond what was ordered). Then it is
 * replayed in date order through the real services, and each event's
 * timestamps are moved back to the moment it happened, so reports, the activity
 * feed and every ledger read like ten weeks of trading. That backdating is the
 * one place this script writes collections directly, as seed:analytics does:
 * replaying in date order is what keeps every movement's before and after
 * consistent with the dates it ends up carrying.
 *
 * Deterministic: a fresh company gets the same history on every run, apart from
 * where "today" falls.
 *
 * NEEDS A TRANSACTION-CAPABLE MONGODB, like every stock mutation.
 *
 * REFUSES TO RUN if the company already has products, inventory, sales or
 * purchase orders, and with NODE_ENV=production.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Types, type Collection, type Model } from 'mongoose';

import { AppException, formatPaise } from '@/common';
import { AppModule } from '@/app.module';
import { AuditLog, type AuditLogDocument } from '@/modules/audit/schemas/audit-log.schema';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { BrandsService } from '@/modules/catalog/brands.service';
import { CategoriesService } from '@/modules/catalog/categories.service';
import { ProductUnit } from '@/modules/catalog/enums/product-unit.enum';
import { SizeType } from '@/modules/catalog/enums/size-type.enum';
import { ProductsService } from '@/modules/catalog/products.service';
import { Brand, type BrandDocument } from '@/modules/catalog/schemas/brand.schema';
import { Category, type CategoryDocument } from '@/modules/catalog/schemas/category.schema';
import {
  normalizeVariantColor,
  normalizeVariantSize,
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { Product, type ProductDocument } from '@/modules/catalog/schemas/product.schema';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import { MembershipsService } from '@/modules/companies/memberships.service';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from '@/modules/companies/schemas/company-membership.schema';
import { Company, type CompanyDocument } from '@/modules/companies/schemas/company.schema';
import { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import { InventoryWriteService } from '@/modules/inventory/inventory-write.service';
import {
  InventoryMovement,
  type InventoryMovementDocument,
} from '@/modules/inventory/schemas/inventory-movement.schema';
import { Inventory, type InventoryDocument } from '@/modules/inventory/schemas/inventory.schema';
import {
  StockTransfer,
  type StockTransferDocument,
} from '@/modules/inventory/schemas/stock-transfer.schema';
import { TransactionService } from '@/modules/inventory/transaction.service';
import {
  Notification,
  type NotificationDocument,
} from '@/modules/notifications/schemas/notification.schema';
import { PurchaseOrdersService } from '@/modules/purchasing/purchase-orders.service';
import { PurchaseReceivingService } from '@/modules/purchasing/purchase-receiving.service';
import { PurchaseReturnsService } from '@/modules/purchasing/purchase-returns.service';
import {
  PurchaseOrder,
  type PurchaseOrderDocument,
} from '@/modules/purchasing/schemas/purchase-order.schema';
import {
  PurchaseReceipt,
  type PurchaseReceiptDocument,
} from '@/modules/purchasing/schemas/purchase-receipt.schema';
import {
  PurchaseReturn,
  type PurchaseReturnDocument,
} from '@/modules/purchasing/schemas/purchase-return.schema';
import { Supplier, type SupplierDocument } from '@/modules/purchasing/schemas/supplier.schema';
import { SuppliersService } from '@/modules/purchasing/suppliers.service';
import { CustomersService } from '@/modules/sales/customers.service';
import { SalesFulfillmentService } from '@/modules/sales/sales-fulfillment.service';
import { SalesService } from '@/modules/sales/sales.service';
import { Customer, type CustomerDocument } from '@/modules/sales/schemas/customer.schema';
import { Sale, type SaleDocument } from '@/modules/sales/schemas/sale.schema';
import { type AuthUser, toAuthUser } from '@/modules/users/dto/auth-user.dto';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { assertSafeScriptEnvironment } from './script-safety';

/* -------------------------------------------------------------------------- */
/* Time                                                                       */
/* -------------------------------------------------------------------------- */

const MS_MINUTE = 60_000;
const MS_HOUR = 60 * MS_MINUTE;
const MS_DAY = 24 * MS_HOUR;
/** India Standard Time, UTC+05:30: the shop's clock. */
const IST_OFFSET_MS = 330 * MS_MINUTE;
/** Days of history, today included. */
const HISTORY_DAYS = 70;
/**
 * Nothing is dated later than this long before the run starts. Every backdated
 * time is then safely older than anything the run itself writes, which is what
 * lets each event find its own records by "written since the event began".
 */
const END_MARGIN_MS = 10 * MS_MINUTE;
/** Ordinary trading stops this long before the end; the day's loose ends fill the gap. */
const LOOSE_ENDS_WINDOW_MS = 30 * MS_MINUTE;

/** UTC milliseconds of the shop's midnight on the day containing `ms`. */
function istMidnight(ms: number): number {
  return Math.floor((ms + IST_OFFSET_MS) / MS_DAY) * MS_DAY - IST_OFFSET_MS;
}

/** `YYYY-MM-DD` on the shop's clock. */
function istDate(ms: number): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 0 = Sunday, on the shop's clock. */
function istWeekday(ms: number): number {
  return new Date(ms + IST_OFFSET_MS).getUTCDay();
}

/** Diwali by year: the festival week is the busiest of a footwear shop's year. */
const DIWALI: Readonly<Record<number, string>> = {
  2025: '2025-10-20',
  2026: '2026-11-08',
  2027: '2027-10-29',
  2028: '2028-10-17',
};

/** Sunday first. Sundays are the big day; Tuesday is the quiet one. */
const WEEKDAY_FACTOR = [1.7, 0.9, 0.6, 0.9, 0.9, 1.0, 1.4] as const;

/** How busy a day is, relative to an ordinary one. */
function demandFactor(dayMs: number): number {
  const weekday = WEEKDAY_FACTOR[istWeekday(dayMs)] ?? 1;
  const date = istDate(dayMs);
  const diwali = DIWALI[Number(date.slice(0, 4))];

  let festive = 1;
  if (diwali !== undefined) {
    const fromDiwali = Math.round((Date.parse(date) - Date.parse(diwali)) / MS_DAY);
    if (fromDiwali >= -10 && fromDiwali <= -4) festive = 2.0;
    else if (fromDiwali >= -3 && fromDiwali <= -1) festive = 2.8;
    else if (fromDiwali === 0) festive = 0.8;
    else if (fromDiwali >= 1 && fromDiwali <= 4) festive = 0.5;
  }

  // Wedding season.
  const monthDay = date.slice(5);
  const wedding = monthDay >= '11-20' && monthDay <= '12-15' ? 1.2 : 1;

  return weekday * festive * wedding;
}

/* -------------------------------------------------------------------------- */
/* Randomness                                                                 */
/* -------------------------------------------------------------------------- */

/** mulberry32: small, fast, and the same sequence on every machine. */
function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weightedPick<T>(
  random: () => number,
  items: readonly T[],
  weight: (item: T) => number,
): T | null {
  let total = 0;
  for (const item of items) total += Math.max(0, weight(item));
  if (total <= 0) return null;

  let roll = random() * total;
  for (const item of items) {
    roll -= Math.max(0, weight(item));
    if (roll < 0) return item;
  }
  return items[items.length - 1] ?? null;
}

function between(random: () => number, low: number, high: number): number {
  return low + Math.floor(random() * (high - low + 1));
}

/* -------------------------------------------------------------------------- */
/* The shop                                                                   */
/* -------------------------------------------------------------------------- */

const SHOP = InventoryLocation.SHOP;
const GODOWN = InventoryLocation.GODOWN;

const CATEGORIES = [
  'Casual Shoe',
  'Sandal',
  'Slipper',
  'Slider',
  'Formal Shoe',
  'Chelsea Boot',
  'Sport Shoe MOC',
  'Sneaker',
  'School Gola Shoe',
  'Sport Shoe DR',
  'Trekking',
  'Thumb Chappal',
  'V-Shape Chappal',
  'T-Shape Chappal',
  '2-Strap Chappal',
  'Ladies Sandal',
  'Bellies',
  'Kids Shoe',
  'Accessories',
] as const;

const BRANDS = [
  'Campus',
  'Paragon',
  'VKC',
  'Walkaroo',
  'Bata',
  'Hush Puppies',
  'Lee Cooper',
  'Woodland',
  'Sparx',
  'Orthorest',
  'Debon',
  'Medifeet',
  'Franky',
  'Markland',
  'Chups',
  'Aerowalk',
  'House Brand',
] as const;

interface SupplierSpec {
  name: string;
  contactPerson: string;
  phone: string;
  email?: string;
  address?: string;
  notes?: string;
  contacts: { name: string; phone?: string; email?: string; designation?: string }[];
  brands: readonly string[];
  /** Days from order to delivery, inclusive range. */
  leadDays: readonly [number, number];
  /** Short code for the supplier's own order references. */
  code: string;
  /** Set up, then switched off: an inactive supplier in the list. */
  inactive?: boolean;
}

/** Phone numbers are on the well-known dummy series, so none of them rings anyone. */
const SUPPLIERS: readonly SupplierSpec[] = [
  {
    name: 'Shree Ganesh Footwear Agency',
    contactPerson: 'Mahesh Agarwal',
    phone: '+91 98765 10001',
    email: 'orders.shreeganesh@example.com',
    address: '21 Market Yard, Pune 411037',
    contacts: [{ name: 'Kiran More', phone: '+91 98765 11001', designation: 'Dispatch' }],
    brands: ['Campus', 'Aerowalk', 'Markland'],
    leadDays: [3, 6],
    code: 'SGF',
  },
  {
    name: 'Mahalaxmi Traders',
    contactPerson: 'Ramesh Shah',
    phone: '+91 98765 10002',
    email: 'mahalaxmi.traders@example.com',
    address: 'Shop 7, Chappal Bazaar, Ahmedabad 380001',
    notes: 'Cash discount 2% if paid within 7 days.',
    contacts: [],
    brands: ['Paragon', 'Chups', 'Debon'],
    leadDays: [2, 4],
    code: 'MLT',
  },
  {
    name: 'Royal Shoe Distributors',
    contactPerson: 'Farhan Siddiqui',
    phone: '+91 98765 10003',
    email: 'royal.shoes@example.com',
    address: '3rd Floor, Crawford Market, Mumbai 400001',
    notes: 'Credit 30 days. Deliveries on Thursdays.',
    contacts: [
      { name: 'Asha Kulkarni', email: 'accounts.royal@example.com', designation: 'Accounts' },
    ],
    brands: ['Bata', 'Hush Puppies'],
    leadDays: [5, 8],
    code: 'RSD',
  },
  {
    name: 'Patel Footwear Wholesale',
    contactPerson: 'Hitesh Patel',
    phone: '+91 98765 10004',
    address: 'Ring Road, Surat 395002',
    contacts: [],
    brands: ['Walkaroo', 'VKC'],
    leadDays: [3, 5],
    code: 'PFW',
  },
  {
    name: 'City Sports Agencies',
    contactPerson: 'Rohit Bansal',
    phone: '+91 98765 10005',
    email: 'citysports@example.com',
    contacts: [{ name: 'Deepa Rao', phone: '+91 98765 11005', designation: 'Sales' }],
    brands: ['Sparx', 'Lee Cooper', 'Franky'],
    leadDays: [4, 7],
    code: 'CSA',
  },
  {
    name: 'Om Sai Leather Works',
    contactPerson: 'Sunil Kadam',
    phone: '+91 98765 10006',
    address: 'MIDC Bhosari, Pune 411026',
    contacts: [],
    brands: ['Woodland', 'Orthorest', 'Medifeet'],
    leadDays: [6, 9],
    code: 'OSL',
  },
  {
    name: 'Sunrise Accessories',
    contactPerson: 'Neeraj Gupta',
    phone: '+91 98765 10007',
    contacts: [],
    brands: ['House Brand'],
    leadDays: [2, 3],
    code: 'SRA',
  },
  {
    name: 'Kolhapur Leather Works',
    contactPerson: 'Sunita Patil',
    phone: '+91 98765 10008',
    notes: 'Kolhapuri chappals. Not buying from them this season.',
    contacts: [],
    brands: [],
    leadDays: [7, 10],
    code: 'KLW',
    inactive: true,
  },
];

interface SizeRun {
  sizes: readonly string[];
  /** Relative demand for each size, in the same order. */
  weights: readonly number[];
  sizeType?: SizeType;
  /** Rupees added to the article's MRP for these sizes (negative for kids' sizes). */
  mrpDelta?: number;
}

const MEN: SizeRun = { sizes: ['6', '7', '8', '9', '10'], weights: [0.6, 1.1, 1.5, 1.2, 0.7] };
const MEN_ELEVEN: SizeRun = { sizes: ['11'], weights: [0.3], mrpDelta: 100 };
const PREMIUM: SizeRun = { sizes: ['7', '8', '9', '10'], weights: [1.0, 1.5, 1.2, 0.6] };
const LADIES: SizeRun = { sizes: ['4', '5', '6', '7', '8'], weights: [0.5, 1.1, 1.5, 1.0, 0.5] };
const SCHOOL_SMALL: SizeRun = {
  sizes: ['10', '11', '12', '13'],
  weights: [0.7, 1.0, 1.0, 0.9],
  sizeType: SizeType.SMALL,
  mrpDelta: -50,
};
const SCHOOL_BIG: SizeRun = {
  sizes: ['1', '2', '3', '4', '5'],
  weights: [1.0, 0.9, 0.8, 0.6, 0.5],
};
const KIDS_SMALL: SizeRun = {
  sizes: ['10', '11', '12', '13'],
  weights: [0.7, 1.0, 1.0, 0.9],
  sizeType: SizeType.SMALL,
  mrpDelta: -100,
};
const KIDS_BIG: SizeRun = { sizes: ['1', '2', '3'], weights: [0.9, 0.8, 0.6] };
const KIDS_SANDAL: SizeRun = {
  sizes: ['8', '9', '10', '11', '12', '13'],
  weights: [0.5, 0.7, 0.9, 1.0, 1.0, 0.8],
  sizeType: SizeType.SMALL,
};
const ONE_SIZE: SizeRun = { sizes: ['FREE'], weights: [1] };

/** The first colour sells best. */
const COLOR_WEIGHTS = [1.0, 0.7, 0.45] as const;

interface ArticleSpec {
  articleNo: string;
  articleName: string;
  brand: (typeof BRANDS)[number];
  category: (typeof CATEGORIES)[number];
  /** Rupees. The purchase price is 70% of it, as the shop's own articles are. */
  mrp: number;
  unit?: ProductUnit;
  description?: string;
  runs: readonly SizeRun[];
  colors: readonly string[];
  /** Relative demand. Accessories have their own path and leave it 0. */
  pop: number;
  /** Colours the shop has stopped reordering: they sell out and stay out. */
  discontinued?: readonly string[];
  accessory?: boolean;
}

const ARTICLES: readonly ArticleSpec[] = [
  {
    articleNo: '22G-418',
    articleName: 'Campus Maxico',
    brand: 'Campus',
    category: 'Sport Shoe DR',
    mrp: 1499,
    description: 'Lightweight running shoe with a cushioned sole.',
    runs: [MEN, MEN_ELEVEN],
    colors: ['Black', 'Navy/L. Gray', 'Grey'],
    pop: 10,
  },
  {
    articleNo: '2G-806',
    articleName: 'Campus North Plus',
    brand: 'Campus',
    category: 'Sneaker',
    mrp: 1299,
    runs: [MEN],
    colors: ['White', 'Black'],
    pop: 7,
  },
  {
    articleNo: 'SM-702',
    articleName: 'Sparx Running Shoe',
    brand: 'Sparx',
    category: 'Sport Shoe DR',
    mrp: 1199,
    runs: [MEN],
    colors: ['Black/Red', 'Navy/Orange'],
    pop: 7,
  },
  {
    articleNo: 'SX-0485',
    articleName: 'Sparx Mesh Sneaker',
    brand: 'Sparx',
    category: 'Sneaker',
    mrp: 1099,
    runs: [MEN],
    colors: ['White', 'Black'],
    pop: 5,
  },
  {
    articleNo: 'LC-3011',
    articleName: 'Lee Cooper Street Sneaker',
    brand: 'Lee Cooper',
    category: 'Sneaker',
    mrp: 2499,
    runs: [PREMIUM],
    colors: ['White', 'Black'],
    pop: 2.5,
  },
  {
    articleNo: 'AW-4218',
    articleName: 'Aerowalk Sport MOC',
    brand: 'Aerowalk',
    category: 'Sport Shoe MOC',
    mrp: 899,
    runs: [MEN],
    colors: ['Black', 'Grey'],
    pop: 5,
    discontinued: ['Grey'],
  },
  {
    articleNo: 'WG-5007',
    articleName: 'Walkaroo Casual Lace-up',
    brand: 'Walkaroo',
    category: 'Casual Shoe',
    mrp: 999,
    runs: [MEN],
    colors: ['Brown', 'Black'],
    pop: 5,
  },
  {
    articleNo: '854-6130',
    articleName: 'Bata Casual Loafer',
    brand: 'Bata',
    category: 'Casual Shoe',
    mrp: 1799,
    description: 'Slip-on loafer in soft synthetic leather.',
    runs: [MEN],
    colors: ['Tan', 'Brown'],
    pop: 4,
  },
  {
    articleNo: 'HP-8541',
    articleName: 'Hush Puppies Casual Derby',
    brand: 'Hush Puppies',
    category: 'Casual Shoe',
    mrp: 3499,
    runs: [PREMIUM],
    colors: ['Tan', 'Black'],
    pop: 1.5,
  },
  {
    articleNo: '821-6044',
    articleName: 'Bata Formal Oxford',
    brand: 'Bata',
    category: 'Formal Shoe',
    mrp: 1599,
    runs: [MEN],
    colors: ['Black', 'Brown'],
    pop: 4,
  },
  {
    articleNo: 'FK-210',
    articleName: 'Franky Formal Derby',
    brand: 'Franky',
    category: 'Formal Shoe',
    mrp: 1299,
    runs: [MEN],
    colors: ['Black'],
    pop: 3,
  },
  {
    articleNo: 'HP-8242',
    articleName: 'Hush Puppies Leather Oxford',
    brand: 'Hush Puppies',
    category: 'Formal Shoe',
    mrp: 3999,
    description: 'Full-grain leather, leather lining.',
    runs: [PREMIUM],
    colors: ['Black', 'Brown'],
    pop: 1.5,
  },
  {
    articleNo: 'WD-2525',
    articleName: 'Woodland Chelsea Boot',
    brand: 'Woodland',
    category: 'Chelsea Boot',
    mrp: 4495,
    runs: [PREMIUM],
    colors: ['Camel', 'Brown'],
    pop: 1,
  },
  {
    articleNo: 'WD-1180',
    articleName: 'Woodland Trekking Shoe',
    brand: 'Woodland',
    category: 'Trekking',
    mrp: 3995,
    runs: [PREMIUM],
    colors: ['Olive', 'Brown'],
    pop: 1,
  },
  {
    articleNo: 'MK-T120',
    articleName: 'Markland Trekking',
    brand: 'Markland',
    category: 'Trekking',
    mrp: 1399,
    runs: [MEN],
    colors: ['Grey/Black'],
    pop: 2,
  },
  {
    articleNo: 'PG-K1401',
    articleName: 'Paragon Stimulus Sandal',
    brand: 'Paragon',
    category: 'Sandal',
    mrp: 649,
    runs: [MEN],
    colors: ['Black', 'Brown'],
    pop: 7,
  },
  {
    articleNo: 'WG-1013',
    articleName: 'Walkaroo Floater Sandal',
    brand: 'Walkaroo',
    category: 'Sandal',
    mrp: 549,
    runs: [MEN],
    colors: ['Black', 'Navy'],
    pop: 8,
  },
  {
    articleNo: 'VKC-3366',
    articleName: 'VKC Pride Sandal',
    brand: 'VKC',
    category: 'Sandal',
    mrp: 449,
    runs: [MEN],
    colors: ['Black', 'Brown'],
    pop: 6,
  },
  {
    articleNo: 'PG-SLD9',
    articleName: 'Paragon Slider',
    brand: 'Paragon',
    category: 'Slider',
    mrp: 399,
    runs: [MEN],
    colors: ['Black', 'Navy'],
    pop: 7,
  },
  {
    articleNo: 'CH-SL22',
    articleName: 'Chups Slider',
    brand: 'Chups',
    category: 'Slider',
    mrp: 299,
    runs: [MEN],
    colors: ['Black', 'Blue'],
    pop: 5,
  },
  {
    articleNo: 'PG-1031',
    articleName: 'Paragon Hawai Chappal',
    brand: 'Paragon',
    category: 'Thumb Chappal',
    mrp: 199,
    runs: [MEN],
    colors: ['Blue', 'Black', 'Red'],
    pop: 10,
  },
  {
    articleNo: 'VKC-0721',
    articleName: 'VKC V-Strap Chappal',
    brand: 'VKC',
    category: 'V-Shape Chappal',
    mrp: 249,
    runs: [MEN],
    colors: ['Black', 'Brown'],
    pop: 6,
  },
  {
    articleNo: 'WG-T110',
    articleName: 'Walkaroo T-Strap Chappal',
    brand: 'Walkaroo',
    category: 'T-Shape Chappal',
    mrp: 299,
    runs: [MEN],
    colors: ['Brown', 'Black'],
    pop: 5,
  },
  {
    articleNo: 'OR-2S05',
    articleName: 'Orthorest Two-Strap Chappal',
    brand: 'Orthorest',
    category: '2-Strap Chappal',
    mrp: 899,
    runs: [MEN],
    colors: ['Brown', 'Black'],
    pop: 3,
  },
  {
    articleNo: 'MF-1102',
    articleName: 'Medifeet Diabetic Slipper',
    brand: 'Medifeet',
    category: 'Slipper',
    mrp: 749,
    description: 'Soft, wide-fit slipper for sensitive feet.',
    runs: [MEN],
    colors: ['Black', 'Grey'],
    pop: 2,
  },
  {
    articleNo: 'DB-301',
    articleName: 'Debon Daily Slipper',
    brand: 'Debon',
    category: 'Slipper',
    mrp: 249,
    runs: [MEN],
    colors: ['Black', 'Navy'],
    pop: 5,
  },
  {
    articleNo: 'PG-L702',
    articleName: 'Paragon Ladies Sandal',
    brand: 'Paragon',
    category: 'Ladies Sandal',
    mrp: 499,
    runs: [LADIES],
    colors: ['Mahendi', 'Black', 'Cherry'],
    pop: 5,
  },
  {
    articleNo: 'WG-L455',
    articleName: 'Walkaroo Ladies Bellies',
    brand: 'Walkaroo',
    category: 'Bellies',
    mrp: 699,
    runs: [LADIES],
    colors: ['Beige', 'Black', 'Peach'],
    pop: 4,
  },
  {
    articleNo: '661-5521',
    articleName: 'Bata Ladies Block Heel',
    brand: 'Bata',
    category: 'Ladies Sandal',
    mrp: 999,
    runs: [LADIES],
    colors: ['Black/Golden', 'Tan'],
    pop: 3,
  },
  {
    articleNo: 'BT-SC01',
    articleName: 'Bata School Shoe',
    brand: 'Bata',
    category: 'School Gola Shoe',
    mrp: 499,
    description: 'Kids sizes 10 to 13 (small), then 1 to 5.',
    runs: [SCHOOL_SMALL, SCHOOL_BIG],
    colors: ['Black', 'White'],
    pop: 4,
  },
  {
    articleNo: 'CK-1207',
    articleName: 'Campus Kids Sport',
    brand: 'Campus',
    category: 'Kids Shoe',
    mrp: 899,
    runs: [KIDS_SMALL, KIDS_BIG],
    colors: ['Navy', 'Black/Red'],
    pop: 3,
  },
  {
    articleNo: 'FR-KS40',
    articleName: 'Franky Kids Sandal',
    brand: 'Franky',
    category: 'Kids Shoe',
    mrp: 399,
    runs: [KIDS_SANDAL],
    colors: ['Blue', 'Pink'],
    pop: 3,
  },
  {
    articleNo: 'ACC-SOCK3',
    articleName: 'Cotton Socks, 3 Pairs',
    brand: 'House Brand',
    category: 'Accessories',
    mrp: 149,
    unit: ProductUnit.PACK,
    runs: [ONE_SIZE],
    colors: ['Black', 'White'],
    pop: 0,
    accessory: true,
  },
  {
    articleNo: 'ACC-POL40',
    articleName: 'Shoe Polish, 40 g',
    brand: 'House Brand',
    category: 'Accessories',
    mrp: 99,
    unit: ProductUnit.PIECE,
    runs: [ONE_SIZE],
    colors: ['Black', 'Brown'],
    pop: 0,
    accessory: true,
  },
];

interface CustomerSpec {
  name: string;
  email?: string;
  address?: string;
  notes?: string;
  /** How often they come back. */
  weight: number;
  /** Registered, never bought: an empty customer history. */
  neverBuys?: boolean;
}

const CUSTOMERS: readonly CustomerSpec[] = [
  {
    name: 'Rajesh Kumar',
    email: 'rajesh.kumar@example.com',
    address: '12 Linking Road, Bandra West, Mumbai 400050',
    weight: 3,
  },
  { name: 'Priya Sharma', email: 'priya.sharma@example.com', weight: 3 },
  {
    name: 'Imran Qureshi',
    address: 'Shop 4, MG Road, Pune 411001',
    weight: 3,
    notes: 'Prefers wide fit.',
  },
  { name: 'Sunita Patil', weight: 3, notes: 'Buys school shoes for three kids.' },
  { name: 'Amit Verma', email: 'amit.verma@example.com', weight: 3 },
  { name: 'Neha Gupta', weight: 2.5 },
  { name: 'Vikram Singh', address: 'B-204, Green Park Society, Kothrud, Pune 411038', weight: 2.5 },
  { name: 'Kavita Joshi', email: 'kavita.joshi@example.com', weight: 2.5 },
  { name: 'Arjun Nair', weight: 1 },
  { name: 'Fatima Shaikh', weight: 1 },
  { name: 'Rohan Mehta', email: 'rohan.mehta@example.com', weight: 1 },
  { name: 'Pooja Iyer', weight: 1 },
  { name: 'Sanjay Yadav', weight: 1, notes: 'Diabetic: Medifeet only.' },
  { name: 'Meena Pillai', weight: 1 },
  { name: 'Deepak Chauhan', address: 'Near Bus Stand, Hadapsar, Pune 411028', weight: 1 },
  { name: 'Anjali Desai', email: 'anjali.desai@example.com', weight: 1 },
  { name: 'Manoj Tiwari', weight: 1 },
  { name: 'Shabana Khan', weight: 1 },
  { name: 'Karan Malhotra', email: 'karan.malhotra@example.com', weight: 1 },
  { name: 'Lakshmi Reddy', weight: 1 },
  { name: 'Harish Bhatt', weight: 1 },
  { name: 'Nisha Agarwal', weight: 1 },
  { name: 'Suresh Gowda', address: '45 Station Road, Wakad, Pune 411057', weight: 1 },
  { name: 'Ritu Saxena', weight: 1 },
  { name: 'Abdul Rahman', weight: 1 },
  { name: 'Geeta Kulkarni', weight: 1 },
  { name: 'Prakash Jain', weight: 1, notes: 'Asked for a wholesale rate on 20+ pairs.' },
  { name: 'Swati Deshmukh', email: 'swati.deshmukh@example.com', weight: 0, neverBuys: true },
  { name: 'Gurpreet Kaur', weight: 0, neverBuys: true },
  {
    name: 'Mohan Das',
    weight: 0,
    neverBuys: true,
    notes: 'Wants a call when Woodland boots in size 11 arrive.',
  },
];

function customerPhone(index: number): string {
  return `+91 98765 4${String(3200 + index).padStart(4, '0')}`;
}

/* -------------------------------------------------------------------------- */
/* People                                                                     */
/* -------------------------------------------------------------------------- */

type ActorKey = 'admin' | 'manager1' | 'manager2' | 'staff1' | 'staff2' | 'staff3';

/** Members this script adds to the three that seed:dev-company creates. */
const EXTRA_MEMBERS: readonly { key: ActorKey; name: string; role: CompanyRole }[] = [
  { key: 'manager2', name: 'Suresh Patel', role: CompanyRole.MANAGER },
  { key: 'staff2', name: 'Anil Yadav', role: CompanyRole.STAFF },
  { key: 'staff3', name: 'Pooja Singh', role: CompanyRole.STAFF },
];

/** Weekly day off, Sunday = 0. */
const DAY_OFF: Readonly<Record<ActorKey, number | null>> = {
  admin: null,
  manager1: 2,
  manager2: 0,
  staff1: 3,
  staff2: 4,
  staff3: 5,
};
/** staff2 joins on this day of the history; staff3 leaves on this one. */
const STAFF2_JOINS = 12;
const STAFF3_LEAVES = 45;

/* -------------------------------------------------------------------------- */
/* The plan                                                                   */
/* -------------------------------------------------------------------------- */

interface Policy {
  point: number;
  target: number;
}

interface PlanVariant {
  key: string;
  article: ArticleSpec;
  size: string;
  color: string;
  sizeType: SizeType;
  mrpPaise: number;
  costPaise: number;
  /** Relative demand within its article. */
  weight: number;
  /** Expected pairs a day. */
  rate: number;
  shop: Policy;
  godown: Policy;
  discontinued: boolean;
  supplier: number;
}

interface Line {
  key: string;
  quantity: number;
}

interface PricedLine extends Line {
  unitPaise: number;
}

type Planned =
  | {
      kind: 'opening';
      at: number;
      actor: ActorKey;
      lines: (Line & { location: InventoryLocation })[];
      note: string;
    }
  | {
      kind: 'policy';
      at: number;
      actor: ActorKey;
      positions: { key: string; location: InventoryLocation }[];
    }
  | {
      kind: 'transfer';
      at: number;
      actor: ActorKey;
      from: InventoryLocation;
      to: InventoryLocation;
      lines: Line[];
      reason: string;
    }
  | {
      kind: 'adjust';
      at: number;
      actor: ActorKey;
      key: string;
      location: InventoryLocation;
      physical: number;
      reason: string;
    }
  | {
      kind: 'po';
      at: number;
      actor: ActorKey;
      ref: number;
      supplier: number;
      lines: PricedLine[];
      expectedAt: number;
      submit: boolean;
      supplierReference?: string;
      notes?: string;
    }
  | { kind: 'po-cancel'; at: number; actor: ActorKey; ref: number }
  | {
      kind: 'receive';
      at: number;
      actor: ActorKey;
      ref: number;
      location: InventoryLocation;
      lines: Line[];
      notes?: string;
    }
  | {
      kind: 'po-return';
      at: number;
      actor: ActorKey;
      ref: number;
      location: InventoryLocation;
      lines: Line[];
      reason: string;
    }
  | { kind: 'customer'; at: number; actor: ActorKey; index: number }
  | {
      kind: 'sale';
      at: number;
      actor: ActorKey;
      ref: number;
      customer: number | null;
      lines: PricedLine[];
      notes?: string;
      outcome: 'draft' | 'confirmed' | 'fulfilled';
      location: InventoryLocation;
    }
  | { kind: 'sale-cancel'; at: number; actor: ActorKey; ref: number }
  | {
      kind: 'sale-return';
      at: number;
      actor: ActorKey;
      ref: number;
      location: InventoryLocation;
      notes?: string;
    }
  | { kind: 'deactivate'; at: number; actor: ActorKey; member: ActorKey };

type OrderStatus = 'DRAFT' | 'PENDING' | 'PARTIAL' | 'RECEIVED' | 'CANCELLED';
type SaleState = 'DRAFT' | 'CONFIRMED' | 'FULFILLED' | 'CANCELLED' | 'RETURNED';
type StockStateName = 'NORMAL' | 'LOW' | 'OUT_OF_STOCK';

interface PlanOrder {
  supplier: number;
  status: OrderStatus;
  lines: Map<string, { ordered: number; received: number; returned: number }>;
  /** Raised to be cancelled: its quantities never count as on the way. */
  doomed: boolean;
}

interface Plan {
  events: Planned[];
  stock: Map<string, number>;
  orders: Map<number, PlanOrder>;
  sales: Map<number, { state: SaleState; lines: PricedLine[] }>;
  /** Stock-state changes that raise a notification, by location. */
  alerts: Record<InventoryLocation, number>;
  firstDay: number;
  endMs: number;
}

const variantKey = (articleNo: string, size: string, color: string, sizeType: SizeType): string =>
  `${articleNo.toUpperCase()}|${normalizeVariantSize(size)}|${normalizeVariantColor(color)}|${sizeType}`;

const positionKey = (key: string, location: InventoryLocation): string => `${key}@${location}`;

/** Expected pairs sold a day, accessories excluded. Sizes the min-stock policies. */
const PAIRS_PER_DAY = 7.5;
/** An ordinary day's sales, before the weekday and season. */
const SALES_PER_DAY = 4.2;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function buildCatalog(): PlanVariant[] {
  const totalPop = ARTICLES.reduce((sum, article) => sum + article.pop, 0);
  const variants: PlanVariant[] = [];

  for (const article of ARTICLES) {
    const supplier = SUPPLIERS.findIndex((spec) => spec.brands.includes(article.brand));
    if (supplier < 0) throw new Error(`No supplier carries ${article.brand}.`);

    const inArticle: PlanVariant[] = [];
    for (const run of article.runs) {
      for (const [sizeIndex, size] of run.sizes.entries()) {
        for (const [colorIndex, color] of article.colors.entries()) {
          const mrp = article.mrp + (run.mrpDelta ?? 0);
          const sizeType = run.sizeType ?? SizeType.BIG;
          inArticle.push({
            key: variantKey(article.articleNo, size, color, sizeType),
            article,
            size,
            color,
            sizeType,
            mrpPaise: mrp * 100,
            costPaise: Math.round(mrp * 100 * 0.7),
            weight: (run.weights[sizeIndex] ?? 1) * (COLOR_WEIGHTS[colorIndex] ?? 0.3),
            rate: 0,
            shop: { point: 1, target: 2 },
            godown: { point: 1, target: 3 },
            discontinued: article.discontinued?.includes(color) ?? false,
            supplier,
          });
        }
      }
    }

    const articleWeight = inArticle.reduce((sum, variant) => sum + variant.weight, 0);
    for (const variant of inArticle) {
      if (article.accessory === true) {
        variant.rate = 0.5;
        variant.shop = { point: 3, target: 10 };
        variant.godown = { point: 6, target: 24 };
      } else {
        variant.rate = (article.pop / totalPop) * (variant.weight / articleWeight) * PAIRS_PER_DAY;
        const shopTarget = clamp(Math.ceil(variant.rate * 6) + 1, 2, 6);
        const godownTarget = clamp(Math.ceil(variant.rate * 18) + 2, 3, 16);
        variant.shop = { point: 0, target: shopTarget };
        variant.godown = { point: clamp(Math.ceil(godownTarget / 3), 1, 5), target: godownTarget };
      }
    }
    variants.push(...inArticle);
  }

  // The quickest third keep a spare pair on the shelf and speak when it goes; the
  // rest only when the shelf is empty.
  const rates = variants
    .filter((variant) => variant.article.accessory !== true)
    .map((variant) => variant.rate)
    .sort((left, right) => left - right);
  const quick = rates[Math.floor(rates.length * 0.7)] ?? Infinity;
  for (const variant of variants) {
    if (variant.article.accessory === true || variant.rate < quick) continue;
    variant.shop = { point: 1, target: Math.max(3, variant.shop.target) };
  }

  return variants;
}

function stockStateOf(quantity: number, point: number | null): StockStateName {
  if (quantity <= 0) return 'OUT_OF_STOCK';
  if (point === null) return 'NORMAL';
  return quantity <= point ? 'LOW' : 'NORMAL';
}

function raisesAlert(from: StockStateName, to: StockStateName): boolean {
  if (from === to) return false;
  if (to === 'OUT_OF_STOCK') return true;
  return to === 'LOW' && from === 'NORMAL';
}

/**
 * Ten weeks of a shop's life, planned against a simulated count.
 *
 * Everything is decided here; execution only replays it. Each day is a queue of
 * tasks sorted by time, and a task decides what happens from the stock AS IT IS
 * at that moment, so a sale never asks for a pair the shop does not have.
 */
function planHistory(catalog: readonly PlanVariant[], endMs: number): Plan {
  const random = makeRandom(0x5eed_d3a0);
  const byKey = new Map(catalog.map((variant) => [variant.key, variant]));
  const variantOf = (key: string): PlanVariant => {
    const variant = byKey.get(key);
    if (variant === undefined) throw new Error(`Unknown variant ${key}`);
    return variant;
  };

  const today = istMidnight(endMs);
  const firstDay = today - (HISTORY_DAYS - 1) * MS_DAY;
  const dayStart = (day: number): number => firstDay + day * MS_DAY;
  const clock = (day: number, hour: number, minute = 0): number =>
    dayStart(day) + hour * MS_HOUR + minute * MS_MINUTE;
  const tradingEnd = endMs - LOOSE_ENDS_WINDOW_MS;

  const events: Planned[] = [];
  const stock = new Map<string, number>();
  const exists = new Set<string>();
  const policies = new Map<string, number>();
  const states = new Map<string, StockStateName>();
  const alerts: Record<InventoryLocation, number> = { [SHOP]: 0, [GODOWN]: 0 };
  const orders = new Map<number, PlanOrder>();
  const sales = new Map<number, { state: SaleState; lines: PricedLine[] }>();
  const customersCreated = new Set<number>();
  let awaitingPolicy: { key: string; location: InventoryLocation }[] = [];
  let lastAt = 0;
  let nextOrderRef = 1;
  let nextSaleRef = 1;
  let receiptCount = 0;
  let returnsPlanned = 0;
  let delayedOrderPlanned = false;

  const qty = (key: string, location: InventoryLocation): number =>
    stock.get(positionKey(key, location)) ?? 0;

  const setQty = (key: string, location: InventoryLocation, quantity: number): void => {
    if (quantity < 0)
      throw new Error(`Plan error: ${key} at ${location} would go to ${String(quantity)}`);
    const slot = positionKey(key, location);
    if (!exists.has(slot)) {
      exists.add(slot);
      awaitingPolicy.push({ key, location });
    }
    stock.set(slot, quantity);
    const next = stockStateOf(quantity, policies.get(slot) ?? null);
    const previous = states.get(slot) ?? 'NORMAL';
    if (raisesAlert(previous, next)) alerts[location] += 1;
    states.set(slot, next);
  };

  const apply = (event: Planned): void => {
    switch (event.kind) {
      case 'opening':
        for (const line of event.lines) setQty(line.key, line.location, line.quantity);
        break;
      case 'policy':
        for (const position of event.positions) {
          const slot = positionKey(position.key, position.location);
          const variant = variantOf(position.key);
          const policy = position.location === SHOP ? variant.shop : variant.godown;
          policies.set(slot, policy.point);
          const next = stockStateOf(qty(position.key, position.location), policy.point);
          const previous = states.get(slot) ?? 'NORMAL';
          if (raisesAlert(previous, next)) alerts[position.location] += 1;
          states.set(slot, next);
        }
        break;
      case 'transfer':
        for (const line of event.lines) {
          setQty(line.key, event.from, qty(line.key, event.from) - line.quantity);
          setQty(line.key, event.to, qty(line.key, event.to) + line.quantity);
        }
        break;
      case 'adjust':
        setQty(event.key, event.location, event.physical);
        break;
      case 'po':
        orders.set(event.ref, {
          supplier: event.supplier,
          status: event.submit ? 'PENDING' : 'DRAFT',
          lines: new Map(
            event.lines.map((line) => [
              line.key,
              { ordered: line.quantity, received: 0, returned: 0 },
            ]),
          ),
          doomed: orders.get(event.ref)?.doomed ?? false,
        });
        break;
      case 'po-cancel': {
        const order = orders.get(event.ref);
        if (order === undefined) throw new Error('Plan error: cancelling an unknown order');
        order.status = 'CANCELLED';
        break;
      }
      case 'receive': {
        const order = orders.get(event.ref);
        if (order === undefined) throw new Error('Plan error: receiving an unknown order');
        for (const line of event.lines) {
          const item = order.lines.get(line.key);
          if (item === undefined || item.received + line.quantity > item.ordered) {
            throw new Error('Plan error: receiving more than was ordered');
          }
          item.received += line.quantity;
          setQty(line.key, event.location, qty(line.key, event.location) + line.quantity);
        }
        order.status = [...order.lines.values()].every((item) => item.received >= item.ordered)
          ? 'RECEIVED'
          : 'PARTIAL';
        break;
      }
      case 'po-return': {
        const order = orders.get(event.ref);
        if (order === undefined) throw new Error('Plan error: returning to an unknown order');
        for (const line of event.lines) {
          const item = order.lines.get(line.key);
          if (item === undefined || item.returned + line.quantity > item.received) {
            throw new Error('Plan error: returning more than was received');
          }
          item.returned += line.quantity;
          setQty(line.key, event.location, qty(line.key, event.location) - line.quantity);
        }
        break;
      }
      case 'customer':
        customersCreated.add(event.index);
        break;
      case 'sale': {
        const state: SaleState =
          event.outcome === 'draft'
            ? 'DRAFT'
            : event.outcome === 'confirmed'
              ? 'CONFIRMED'
              : 'FULFILLED';
        sales.set(event.ref, { state, lines: event.lines });
        if (event.outcome === 'fulfilled') {
          for (const line of event.lines) {
            setQty(line.key, event.location, qty(line.key, event.location) - line.quantity);
          }
        }
        break;
      }
      case 'sale-cancel': {
        const sale = sales.get(event.ref);
        if (sale === undefined || (sale.state !== 'DRAFT' && sale.state !== 'CONFIRMED')) {
          throw new Error('Plan error: cancelling a sale that cannot be cancelled');
        }
        sale.state = 'CANCELLED';
        break;
      }
      case 'sale-return': {
        const sale = sales.get(event.ref);
        if (sale === undefined || sale.state !== 'FULFILLED') {
          throw new Error('Plan error: returning a sale that was not fulfilled');
        }
        sale.state = 'RETURNED';
        for (const line of sale.lines) {
          setQty(line.key, event.location, qty(line.key, event.location) + line.quantity);
        }
        break;
      }
      case 'deactivate':
        break;
    }
  };

  /** Records an event at `at` or just after the last one: the ledger stays in date order. */
  const emit = (event: Planned): void => {
    event.at = Math.max(event.at, lastAt + 1000);
    if (event.at > endMs) throw new Error(`Plan error: ${event.kind} dated after the end`);
    lastAt = event.at;
    apply(event);
    events.push(event);
  };

  const emitPolicies = (at: number): void => {
    if (awaitingPolicy.length === 0) return;
    const positions = awaitingPolicy;
    awaitingPolicy = [];
    emit({ kind: 'policy', at, actor: 'admin', positions });
  };

  /* --- who is working ---------------------------------------------------- */

  const working = (key: ActorKey, day: number): boolean => {
    if (DAY_OFF[key] === istWeekday(dayStart(day))) return false;
    if (key === 'staff2' && day < STAFF2_JOINS) return false;
    if (key === 'staff3' && day >= STAFF3_LEAVES) return false;
    return true;
  };

  const counterStaff = (day: number): ActorKey => {
    const roster: [ActorKey, number][] = [
      ['staff1', 1],
      ['staff2', 1],
      ['staff3', 1],
      ['manager1', 0.4],
      ['manager2', 0.3],
    ];
    const on = roster.filter(([key]) => working(key, day));
    return weightedPick(random, on, ([, weight]) => weight)?.[0] ?? 'manager1';
  };

  const managerOnDuty = (day: number): ActorKey =>
    working('manager1', day) ? 'manager1' : working('manager2', day) ? 'manager2' : 'staff1';

  /* --- selling ----------------------------------------------------------- */

  const sellable = catalog.filter((variant) => variant.article.accessory !== true);
  const accessories = catalog.filter((variant) => variant.article.accessory === true);
  const articles = ARTICLES.filter((article) => article.accessory !== true);
  const variantsOf = new Map(
    articles.map((article) => [
      article.articleNo,
      sellable.filter((variant) => variant.article === article),
    ]),
  );
  const onHand = (key: string): number => qty(key, SHOP) + qty(key, GODOWN);

  /** What a customer walks out with: their pick, or another size if theirs has gone. */
  const chooseVariant = (article: ArticleSpec, taken: Set<string>): PlanVariant | null => {
    const pool = (variantsOf.get(article.articleNo) ?? []).filter(
      (variant) => !taken.has(variant.key),
    );
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const wanted = weightedPick(random, pool, (variant) => variant.weight);
      if (wanted !== null && onHand(wanted.key) > 0) return wanted;
    }
    return null;
  };

  const chooseArticle = (): ArticleSpec | null =>
    weightedPick(random, articles, (article) => article.pop);

  const pricedLines = (lines: Line[], sameArticle: boolean): PricedLine[] => {
    const scheme = random();
    return lines.map((line, index) => {
      const mrp = variantOf(line.key).mrpPaise;
      let unitPaise = mrp;
      if (variantOf(line.key).article.accessory === true) {
        unitPaise = mrp;
      } else if (scheme < 0.15 && mrp >= 50000) {
        unitPaise = mrp - 5000;
      } else if (scheme < 0.27 && mrp >= 30000) {
        unitPaise = Math.floor((mrp * 0.9) / 1000) * 1000;
      } else if (scheme < 0.34 && index > 0 && sameArticle && mrp >= 30000) {
        // A second pair of the same article at a little off: mixed rates in one article.
        unitPaise = mrp - 2000;
      }
      return { ...line, unitPaise };
    });
  };

  const SALE_NOTES = [
    'Paid by UPI',
    'Card payment',
    'Gift packing done',
    'Exchange: the earlier pair was a size small',
    'Regular customer',
  ];
  const RETURN_NOTES = [
    'Size too small',
    'Size too big',
    'Colour did not match',
    'Stitching came apart within two days',
    'Changed mind, unworn and boxed',
  ];

  const pickCustomer = (at: number, actor: ActorKey): number | null => {
    if (random() < 0.45) return null;
    const index = weightedPick(
      random,
      CUSTOMERS.map((_, position) => position),
      (position) => CUSTOMERS[position]?.weight ?? 0,
    );
    if (index === null) return null;
    if (!customersCreated.has(index)) {
      emit({ kind: 'customer', at: at - 2 * MS_MINUTE, actor, index });
    }
    return index;
  };

  /** One counter sale, decided against the stock as it is at `at`. */
  const planSale = (day: number, at: number): void => {
    const actor = counterStaff(day);
    const taken = new Set<string>();
    const lines: Line[] = [];

    const accessoryOnly = random() < 0.03;
    if (!accessoryOnly) {
      const roll = random();
      const lineCount = roll < 0.62 ? 1 : roll < 0.88 ? 2 : roll < 0.97 ? 3 : 4;
      let article = chooseArticle();
      for (let index = 0; index < lineCount && article !== null; index += 1) {
        const variant = chooseVariant(article, taken);
        if (variant !== null) {
          taken.add(variant.key);
          const cheap = variant.mrpPaise <= 30000;
          const quantity = Math.min(onHand(variant.key), cheap && random() < 0.25 ? 2 : 1);
          if (quantity > 0) lines.push({ key: variant.key, quantity });
        }
        // Kids' shoes and chappals go in families; shoes rarely do.
        const family =
          article.category === 'Kids Shoe' ||
          article.category === 'School Gola Shoe' ||
          article.mrp <= 400;
        if (random() >= (family ? 0.6 : 0.25)) article = chooseArticle();
      }
    }

    if (accessoryOnly || random() < 0.12) {
      const accessory = weightedPick(random, accessories, (variant) =>
        onHand(variant.key) > 0 ? 1 : 0,
      );
      if (accessory !== null) {
        lines.push({
          key: accessory.key,
          quantity: Math.min(onHand(accessory.key), between(random, 1, 2)),
        });
      }
    }
    if (lines.length === 0) return;

    const ref = nextSaleRef;
    nextSaleRef += 1;
    const customer = pickCustomer(at, actor);
    const sameArticle =
      lines.length > 1 && variantOf(lines[0]!.key).article === variantOf(lines[1]!.key).article;
    const notes =
      random() < 0.08 ? SALE_NOTES[between(random, 0, SALE_NOTES.length - 1)] : undefined;

    // A sale abandoned before the stock moved.
    if (random() < 0.02) {
      emit({
        kind: 'sale',
        at,
        actor,
        ref,
        customer,
        lines: pricedLines(lines, sameArticle),
        ...(notes === undefined ? {} : { notes }),
        outcome: 'confirmed',
        location: SHOP,
      });
      const cancelAt = at + between(random, 10, 90) * MS_MINUTE;
      if (cancelAt <= tradingEnd) {
        schedule(cancelAt, () =>
          emit({ kind: 'sale-cancel', at: cancelAt, actor: managerOnDuty(day), ref }),
        );
      }
      return;
    }

    // Where the pairs come from: the shop, the godown, or the godown via the shop.
    let location: InventoryLocation = SHOP;
    const shopHasAll = lines.every((line) => qty(line.key, SHOP) >= line.quantity);
    if (!shopHasAll) {
      const godownHasAll = lines.every((line) => qty(line.key, GODOWN) >= line.quantity);
      if (godownHasAll && random() < 0.4) {
        location = GODOWN;
      } else {
        const bring: Line[] = [];
        for (const line of lines) {
          const short = line.quantity - qty(line.key, SHOP);
          if (short <= 0) continue;
          const variant = variantOf(line.key);
          const wanted = Math.max(short, variant.shop.target - qty(line.key, SHOP));
          const moved = Math.min(qty(line.key, GODOWN), wanted);
          if (moved > 0) bring.push({ key: line.key, quantity: moved });
          if (moved < short) line.quantity = qty(line.key, SHOP) + moved;
        }
        if (bring.length > 0) {
          emit({
            kind: 'transfer',
            at: at - 6 * MS_MINUTE,
            actor: managerOnDuty(day),
            from: GODOWN,
            to: SHOP,
            lines: bring,
            reason: 'Shop ran out, brought from godown',
          });
        }
      }
    }

    const sold = lines.filter((line) => line.quantity > 0);
    if (sold.length === 0) return;

    emit({
      kind: 'sale',
      at,
      actor,
      ref,
      customer,
      lines: pricedLines(sold, sameArticle),
      ...(notes === undefined ? {} : { notes }),
      outcome: 'fulfilled',
      location,
    });

    if (random() < 0.04) {
      const returnDay = day + between(random, 1, 4);
      const returnAt = clock(returnDay, between(random, 11, 19), between(random, 0, 59));
      if (returnAt <= tradingEnd) {
        schedule(returnAt, () =>
          emit({
            kind: 'sale-return',
            at: returnAt,
            actor: counterStaff(returnDay),
            ref,
            location: random() < 0.8 ? SHOP : GODOWN,
            notes: RETURN_NOTES[between(random, 0, RETURN_NOTES.length - 1)]!,
          }),
        );
      }
    }
  };

  /* --- moving stock -------------------------------------------------------- */

  const planRestock = (day: number, at: number): void => {
    const lines: Line[] = [];
    for (const variant of catalog) {
      const shop = qty(variant.key, SHOP);
      const godown = qty(variant.key, GODOWN);
      if (shop > variant.shop.point || godown <= 0) continue;
      const moved = Math.min(godown, variant.shop.target - shop);
      if (moved > 0) lines.push({ key: variant.key, quantity: moved });
    }
    for (let start = 0; start < lines.length; start += 40) {
      emit({
        kind: 'transfer',
        at,
        actor: managerOnDuty(day),
        from: GODOWN,
        to: SHOP,
        lines: lines.slice(start, start + 40),
        reason: 'Morning restock from godown',
      });
    }
  };

  const planSlowMoversBack = (day: number, at: number): void => {
    const candidates = sellable.filter(
      (variant) => variant.rate < 0.02 && qty(variant.key, SHOP) >= 2,
    );
    const lines: Line[] = [];
    for (const variant of candidates) {
      if (lines.length >= 6) break;
      if (random() < 0.5) lines.push({ key: variant.key, quantity: 1 });
    }
    if (lines.length === 0) return;
    emit({
      kind: 'transfer',
      at,
      actor: managerOnDuty(day),
      from: SHOP,
      to: GODOWN,
      lines,
      reason: 'Slow movers back to godown to free display space',
    });
  };

  const ADJUSTMENTS: readonly { location: InventoryLocation; delta: number; reason: string }[] = [
    { location: SHOP, delta: -1, reason: 'Damaged: sole came off on display' },
    { location: GODOWN, delta: 1, reason: 'Found during stock count' },
    { location: SHOP, delta: -1, reason: 'Display pair soiled, written off' },
    { location: GODOWN, delta: -2, reason: 'Stock count correction' },
    { location: SHOP, delta: -1, reason: 'Pair mismatch (two left shoes), written off' },
    { location: GODOWN, delta: -1, reason: 'Rat damage in godown' },
    { location: SHOP, delta: 1, reason: 'Found on the back shelf during count' },
    { location: GODOWN, delta: 0, reason: 'Cycle count: matched' },
    { location: SHOP, delta: -1, reason: 'Damaged in the rain, written off' },
  ];

  const planAdjustment = (day: number, at: number, index: number): void => {
    const spec = ADJUSTMENTS[index % ADJUSTMENTS.length]!;
    const variant = weightedPick(random, sellable, (candidate) =>
      exists.has(positionKey(candidate.key, spec.location)) &&
      qty(candidate.key, spec.location) >= Math.max(1, 1 - spec.delta)
        ? 1
        : 0,
    );
    if (variant === null) return;
    emit({
      kind: 'adjust',
      at,
      actor: random() < 0.7 ? managerOnDuty(day) : 'admin',
      key: variant.key,
      location: spec.location,
      physical: qty(variant.key, spec.location) + spec.delta,
      reason: spec.reason,
    });
  };

  /* --- buying -------------------------------------------------------------- */

  const onTheWay = (key: string): number => {
    let total = 0;
    for (const order of orders.values()) {
      if (order.doomed || (order.status !== 'PENDING' && order.status !== 'PARTIAL')) continue;
      const item = order.lines.get(key);
      if (item !== undefined) total += item.ordered - item.received;
    }
    return total;
  };

  /** What a supplier should send now: every size of an article that is running down. */
  const reorderLines = (supplier: number): PricedLine[] => {
    const lines: PricedLine[] = [];
    for (const article of ARTICLES) {
      const variants = catalog.filter(
        (variant) =>
          variant.article === article && variant.supplier === supplier && !variant.discontinued,
      );
      const needs = variants.some(
        (variant) => qty(variant.key, GODOWN) + onTheWay(variant.key) <= variant.godown.point,
      );
      if (!needs) continue;

      const articleLines: PricedLine[] = [];
      for (const variant of variants) {
        const projected = qty(variant.key, GODOWN) + onTheWay(variant.key);
        if (projected > variant.godown.target * 0.6) continue;
        const shopGap = Math.max(0, variant.shop.target - qty(variant.key, SHOP));
        let quantity = variant.godown.target + shopGap - projected;
        quantity += quantity % 2;
        if (quantity > 0) {
          articleLines.push({ key: variant.key, quantity, unitPaise: variant.costPaise });
        }
      }
      if (articleLines.reduce((sum, line) => sum + line.quantity, 0) >= 4)
        lines.push(...articleLines);
    }
    return lines.slice(0, 60);
  };

  const ORDER_NOTES = [
    'Deliver to godown',
    'Festival stock',
    'Send the full size set',
    'Same rates as last order',
  ];

  const raiseOrder = (
    day: number,
    at: number,
    supplier: number,
    lines: PricedLine[],
    options: { submit: boolean; doomed?: boolean; delayed?: boolean; notes?: string },
  ): number => {
    const ref = nextOrderRef;
    nextOrderRef += 1;
    const spec = SUPPLIERS[supplier]!;
    const scheme = random() < 0.2;
    const priced = lines.map((line) => ({
      ...line,
      unitPaise: scheme ? Math.round(line.unitPaise * 0.97) : line.unitPaise,
    }));
    if (options.doomed === true) {
      orders.set(ref, { supplier, status: 'DRAFT', lines: new Map(), doomed: true });
    }
    const notes =
      options.notes ??
      (random() < 0.4 ? ORDER_NOTES[between(random, 0, ORDER_NOTES.length - 1)] : undefined);
    emit({
      kind: 'po',
      at,
      actor: 'admin',
      ref,
      supplier,
      lines: priced,
      expectedAt: at + between(random, spec.leadDays[1], spec.leadDays[1] + 2) * MS_DAY,
      submit: options.submit,
      supplierReference: `${spec.code}/${istDate(at).slice(0, 4)}/${String(400 + ref * 7).padStart(4, '0')}`,
      ...(notes === undefined ? {} : { notes }),
    });

    if (!options.submit || options.doomed === true || options.delayed === true) return ref;

    // The delivery: whole, or in two parts.
    const leadDays = between(random, spec.leadDays[0], spec.leadDays[1]);
    const deliveryDay = day + leadDays;
    const deliveryAt = clock(deliveryDay, between(random, 12, 17), between(random, 0, 59));
    if (deliveryAt > tradingEnd) return ref;

    const total = priced.reduce((sum, line) => sum + line.quantity, 0);
    const location = total <= 12 && random() < 0.5 ? SHOP : GODOWN;
    const partial = random() < (endMs - at < 12 * MS_DAY ? 0.6 : 0.25);

    schedule(deliveryAt, () => {
      const order = orders.get(ref);
      if (order === undefined || order.status === 'CANCELLED') return;
      const first: Line[] = [];
      const rest: Line[] = [];
      for (const [key, item] of order.lines) {
        const pending = item.ordered - item.received;
        const now = partial ? Math.floor(pending * 0.65) : pending;
        if (now > 0) first.push({ key, quantity: now });
        if (pending - now > 0) rest.push({ key, quantity: pending - now });
      }
      if (first.length === 0) return;
      emit({
        kind: 'receive',
        at: deliveryAt,
        actor: managerOnDuty(deliveryDay),
        ref,
        location,
        lines: first,
        ...(partial ? { notes: 'Part delivery, balance to follow' } : {}),
      });
      receiptCount += 1;

      // Now and then something goes back: a defect found while unpacking.
      const due = receiptCount >= 3 && returnsPlanned < Math.floor(receiptCount / 12) + 1;
      if (due || random() < 0.03) {
        const returnDay = deliveryDay + between(random, 1, 2);
        const returnAt = clock(returnDay, 12, between(random, 0, 59));
        const line = first.find((candidate) => candidate.quantity >= 2) ?? first[0];
        if (line !== undefined && returnAt <= tradingEnd) {
          returnsPlanned += 1;
          schedule(returnAt, () => {
            // Whatever of the delivery is still there: some may have sold since.
            const quantity = Math.min(line.quantity >= 6 ? 2 : 1, qty(line.key, location));
            if (quantity <= 0) return;
            emit({
              kind: 'po-return',
              at: returnAt,
              actor: random() < 0.5 ? 'admin' : managerOnDuty(returnDay),
              ref,
              location,
              lines: [{ key: line.key, quantity }],
              reason: quantity === 2 ? 'Two pairs with sole defect' : 'Wrong colour supplied',
            });
          });
        }
      }

      if (rest.length > 0) {
        const balanceDay = deliveryDay + between(random, 3, 6);
        const balanceAt = clock(balanceDay, between(random, 12, 17), between(random, 0, 59));
        if (balanceAt <= tradingEnd) {
          schedule(balanceAt, () => {
            emit({
              kind: 'receive',
              at: balanceAt,
              actor: managerOnDuty(balanceDay),
              ref,
              location: GODOWN,
              lines: rest,
              notes: 'Balance of the earlier delivery',
            });
            receiptCount += 1;
          });
        }
      }
    });
    return ref;
  };

  const planReviews = (day: number, at: number, half: number): void => {
    for (const [supplier, spec] of SUPPLIERS.entries()) {
      if (spec.inactive === true || supplier % 2 !== half) continue;
      const lines = reorderLines(supplier);
      // Worth a delivery: ten pairs, or less when something has run out.
      const pairs = lines.reduce((sum, line) => sum + line.quantity, 0);
      const anyOut = lines.some((line) => qty(line.key, GODOWN) === 0);
      if (lines.length === 0 || (pairs < 10 && !anyOut)) continue;
      // One order is held up at the supplier and never arrives: overdue, still pending.
      const delayed = !delayedOrderPlanned && endMs - at < 14 * MS_DAY && endMs - at > 9 * MS_DAY;
      if (delayed) delayedOrderPlanned = true;
      raiseOrder(day, at + supplier * 7 * MS_MINUTE, supplier, lines, { submit: true, delayed });
    }
  };

  /** An order raised and later called off: the supplier could not supply. */
  const planDoomedOrder = (day: number, at: number, supplier: number): void => {
    const variants = catalog.filter(
      (variant) => variant.supplier === supplier && !variant.discontinued,
    );
    const lines = variants
      .filter((variant) => variant.rate > 0.02)
      .slice(0, 6)
      .map((variant) => ({ key: variant.key, quantity: 4, unitPaise: variant.costPaise }));
    if (lines.length === 0) return;
    const ref = raiseOrder(day, at, supplier, lines, {
      submit: true,
      doomed: true,
      notes: 'Rush order for the festival',
    });
    const cancelAt = clock(day + 2, 11, 30);
    if (cancelAt <= tradingEnd) {
      schedule(cancelAt, () => emit({ kind: 'po-cancel', at: cancelAt, actor: 'admin', ref }));
    }
  };

  /* --- the day queue ----------------------------------------------------- */

  interface Task {
    at: number;
    order: number;
    run: () => void;
  }
  let scheduled: Task[] = [];
  let taskOrder = 0;
  function schedule(at: number, run: () => void): void {
    scheduled.push({ at, order: taskOrder, run });
    taskOrder += 1;
  }

  for (let day = 0; day < HISTORY_DAYS; day += 1) {
    const start = dayStart(day);
    if (start > tradingEnd) break;

    if (day === 0) {
      schedule(clock(0, 9, 30), () => {
        const lines: (Line & { location: InventoryLocation })[] = [];
        for (const variant of catalog) {
          // Above the min stock from the first day, so the count opens quiet.
          const shop = variant.discontinued
            ? 2
            : Math.max(variant.shop.point + 1, variant.shop.target - between(random, 0, 1));
          const godown = variant.discontinued
            ? 0
            : variant.rate < 0.01 && random() < 0.5
              ? 0
              : Math.max(variant.godown.point + 1, variant.godown.target - between(random, 0, 2));
          if (shop > 0) lines.push({ key: variant.key, location: SHOP, quantity: shop });
          if (godown > 0) lines.push({ key: variant.key, location: GODOWN, quantity: godown });
        }
        emit({
          kind: 'opening',
          at: clock(0, 9, 30),
          actor: 'admin',
          lines,
          note: 'Shop and godown count',
        });
        emitPolicies(clock(0, 9, 45));
      });
    } else {
      // Min stock for the positions that appeared yesterday.
      schedule(clock(day, 9, 50), () => emitPolicies(clock(day, 9, 50)));
    }

    // Restock mornings: Tuesday, Thursday, Saturday. Sunday's rush is left on the shelves.
    if ([2, 4, 6].includes(istWeekday(start))) {
      schedule(clock(day, 10, between(random, 0, 20)), () => planRestock(day, clock(day, 10, 0)));
    }

    // Order days: Monday for half the suppliers, Thursday for the other half.
    if (day >= 3 && (istWeekday(start) === 1 || istWeekday(start) === 4)) {
      const half = istWeekday(start) === 1 ? 0 : 1;
      schedule(clock(day, 11, 30), () => planReviews(day, clock(day, 11, 30), half));
    }

    if (day === 16) schedule(clock(day, 15, 0), () => planDoomedOrder(day, clock(day, 15, 0), 4));
    if (day === 39) schedule(clock(day, 15, 0), () => planDoomedOrder(day, clock(day, 15, 0), 1));

    if ([5, 12, 19, 26, 33, 41, 48, 55, 62].includes(day)) {
      const index = [5, 12, 19, 26, 33, 41, 48, 55, 62].indexOf(day);
      schedule(clock(day, 19, 30), () => planAdjustment(day, clock(day, 19, 30), index));
    }

    if (day === 40 || day === 58) {
      schedule(clock(day, 20, 30), () => planSlowMoversBack(day, clock(day, 20, 30)));
    }

    if (day === STAFF3_LEAVES) {
      schedule(clock(day, 18, 30), () =>
        emit({ kind: 'deactivate', at: clock(day, 18, 30), actor: 'admin', member: 'staff3' }),
      );
    }

    // Customers who registered and have not bought yet.
    for (const [index, spec] of CUSTOMERS.entries()) {
      if (spec.neverBuys !== true) continue;
      const registerDay = 20 + (index % 3) * 21;
      if (registerDay === day) {
        schedule(clock(day, 13, 0), () =>
          emit({ kind: 'customer', at: clock(day, 13, 0), actor: counterStaff(day), index }),
        );
      }
    }

    const count = Math.round(SALES_PER_DAY * demandFactor(start) * (0.75 + random() * 0.5));
    for (let index = 0; index < count; index += 1) {
      const at = clock(day, 10, 0) + Math.floor(random() * 11 * MS_HOUR);
      schedule(at, () => planSale(day, at));
    }

    // Run the day in time order; anything after the end is dropped.
    const dayEnd = dayStart(day + 1);
    const queue = scheduled.filter((task) => task.at < dayEnd);
    scheduled = scheduled.filter((task) => task.at >= dayEnd);
    // Tasks scheduled while the day runs (a cancel an hour later) join the queue.
    while (queue.length > 0) {
      queue.sort((left, right) => left.at - right.at || left.order - right.order);
      const task = queue.shift()!;
      if (task.at > tradingEnd) continue;
      task.run();
      const fresh = scheduled.filter((candidate) => candidate.at < dayEnd);
      if (fresh.length > 0) {
        scheduled = scheduled.filter((candidate) => candidate.at >= dayEnd);
        queue.push(...fresh);
      }
    }
  }

  /* --- loose ends: what is waiting this morning ---------------------------- */

  emitPolicies(tradingEnd);
  const lastDay = Math.floor((istMidnight(endMs) - firstDay) / MS_DAY);
  let looseAt = Math.max(lastAt, tradingEnd) + MS_MINUTE;
  const next = (): number => {
    looseAt += 3 * MS_MINUTE;
    return Math.min(looseAt, endMs);
  };

  const inStockAtShop = (variant: PlanVariant, quantity: number): boolean =>
    qty(variant.key, SHOP) >= quantity;
  const pickWith = (test: (variant: PlanVariant) => boolean): PlanVariant | null =>
    weightedPick(random, sellable, (variant) =>
      test(variant) ? variant.weight * variant.article.pop : 0,
    );

  const createCustomer = (index: number, at: number): void => {
    if (!customersCreated.has(index)) emit({ kind: 'customer', at, actor: 'staff1', index });
  };

  // Confirmed, waiting to be handed over: everything on the shelf.
  {
    const first = pickWith((variant) => inStockAtShop(variant, 1));
    const second = pickWith((variant) => inStockAtShop(variant, 1) && variant.key !== first?.key);
    if (first !== null && second !== null) {
      const at = next();
      createCustomer(1, at);
      const ref = nextSaleRef;
      nextSaleRef += 1;
      emit({
        kind: 'sale',
        at,
        actor: 'staff1',
        ref,
        customer: 1,
        lines: pricedLines(
          [
            { key: first.key, quantity: 1 },
            { key: second.key, quantity: 1 },
          ],
          false,
        ),
        notes: 'Customer will collect in the evening',
        outcome: 'confirmed',
        location: SHOP,
      });
    }
  }

  // Confirmed school shoes for three children: one article, three sizes.
  {
    const school = sellable.filter(
      (variant) =>
        variant.article.articleNo === 'BT-SC01' &&
        variant.color === 'Black' &&
        qty(variant.key, SHOP) > 0,
    );
    if (school.length >= 3) {
      const at = next();
      createCustomer(3, at);
      const ref = nextSaleRef;
      nextSaleRef += 1;
      emit({
        kind: 'sale',
        at,
        actor: 'manager1',
        ref,
        customer: 3,
        lines: pricedLines(
          school.slice(0, 3).map((variant) => ({ key: variant.key, quantity: 1 })),
          true,
        ),
        notes: 'For three kids, collecting after school',
        outcome: 'confirmed',
        location: SHOP,
      });
    }
  }

  // Confirmed, but the shop is a pair short: the fulfil screen flags it.
  {
    const short =
      pickWith(
        (variant) =>
          qty(variant.key, SHOP) <= 1 && qty(variant.key, GODOWN) >= 2 && !variant.discontinued,
      ) ??
      pickWith(
        (variant) =>
          qty(variant.key, SHOP) <= 2 && qty(variant.key, GODOWN) >= 3 && !variant.discontinued,
      );
    const fine = pickWith((variant) => inStockAtShop(variant, 1) && variant.key !== short?.key);
    if (short !== null && fine !== null) {
      const at = next();
      createCustomer(0, at);
      const ref = nextSaleRef;
      nextSaleRef += 1;
      emit({
        kind: 'sale',
        at,
        actor: 'staff2',
        ref,
        customer: 0,
        lines: pricedLines(
          [
            { key: short.key, quantity: qty(short.key, SHOP) + 1 },
            { key: fine.key, quantity: 1 },
          ],
          false,
        ),
        notes: 'Bring the pair from the godown before handing over',
        outcome: 'confirmed',
        location: SHOP,
      });
    }
  }

  // Drafts: a walk-in still deciding, a regular's basket, a school's bulk quote.
  {
    const walkIn = pickWith((variant) => inStockAtShop(variant, 1));
    if (walkIn !== null) {
      const ref = nextSaleRef;
      nextSaleRef += 1;
      emit({
        kind: 'sale',
        at: next(),
        actor: 'staff1',
        ref,
        customer: null,
        lines: pricedLines([{ key: walkIn.key, quantity: 1 }], false),
        outcome: 'draft',
        location: SHOP,
      });
    }

    const basket = [0, 1, 2]
      .map(() => pickWith((variant) => inStockAtShop(variant, 1)))
      .filter((variant): variant is PlanVariant => variant !== null);
    const unique = [...new Map(basket.map((variant) => [variant.key, variant])).values()];
    if (unique.length > 0) {
      const at = next();
      createCustomer(4, at);
      const ref = nextSaleRef;
      nextSaleRef += 1;
      emit({
        kind: 'sale',
        at,
        actor: 'staff2',
        ref,
        customer: 4,
        lines: unique.map((variant) => ({
          key: variant.key,
          quantity: 1,
          unitPaise: Math.floor((variant.mrpPaise * 0.9) / 1000) * 1000,
        })),
        notes: 'Asked for 10% off on three pairs',
        outcome: 'draft',
        location: SHOP,
      });
    }

    const schoolRun = sellable.filter(
      (variant) => variant.article.articleNo === 'BT-SC01' && variant.color === 'Black',
    );
    if (schoolRun.length > 0) {
      const at = next();
      createCustomer(26, at);
      const ref = nextSaleRef;
      nextSaleRef += 1;
      emit({
        kind: 'sale',
        at,
        actor: 'admin',
        ref,
        customer: 26,
        lines: schoolRun.map((variant, index) => ({
          key: variant.key,
          quantity: index < 4 ? 4 : 2,
          unitPaise: variant.mrpPaise - 3000,
        })),
        notes: 'Quote for a school order, waiting for approval',
        outcome: 'draft',
        location: SHOP,
      });
    }
  }

  // Orders being put together: a draft for whoever is running lowest, one for accessories.
  {
    let lowest = -1;
    let lowestLines: PricedLine[] = [];
    for (const [supplier, spec] of SUPPLIERS.entries()) {
      if (spec.inactive === true) continue;
      const lines = reorderLines(supplier);
      if (lines.length > lowestLines.length) {
        lowest = supplier;
        lowestLines = lines;
      }
    }
    if (lowest >= 0) {
      raiseOrder(lastDay, next(), lowest, lowestLines, {
        submit: false,
        notes: 'Draft: confirm rates with the supplier before sending',
      });
    }
    const accessoryLines = accessories.map((variant) => ({
      key: variant.key,
      quantity: 24,
      unitPaise: variant.costPaise,
    }));
    raiseOrder(
      lastDay,
      next(),
      SUPPLIERS.findIndex((spec) => spec.code === 'SRA'),
      accessoryLines,
      {
        submit: false,
      },
    );
  }

  return { events, stock, orders, sales, alerts, firstDay, endMs };
}

/* -------------------------------------------------------------------------- */
/* Reporting the plan                                                         */
/* -------------------------------------------------------------------------- */

function describePlan(logger: Logger, plan: Plan, catalog: readonly PlanVariant[]): void {
  const count = (kind: Planned['kind']): number =>
    plan.events.filter((event) => event.kind === kind).length;

  const saleStates = new Map<SaleState, number>();
  for (const sale of plan.sales.values())
    saleStates.set(sale.state, (saleStates.get(sale.state) ?? 0) + 1);
  const orderStates = new Map<OrderStatus, number>();
  for (const order of plan.orders.values())
    orderStates.set(order.status, (orderStates.get(order.status) ?? 0) + 1);

  let revenue = 0;
  let pairs = 0;
  for (const sale of plan.sales.values()) {
    if (sale.state !== 'FULFILLED') continue;
    for (const line of sale.lines) {
      revenue += line.unitPaise * line.quantity;
      pairs += line.quantity;
    }
  }

  const byKey = new Map(catalog.map((variant) => [variant.key, variant]));
  const states: Record<InventoryLocation, Record<StockStateName, number>> = {
    [SHOP]: { NORMAL: 0, LOW: 0, OUT_OF_STOCK: 0 },
    [GODOWN]: { NORMAL: 0, LOW: 0, OUT_OF_STOCK: 0 },
  };
  let units = 0;
  for (const [slot, quantity] of plan.stock) {
    const [key, location] = slot.split('@') as [string, InventoryLocation];
    const variant = byKey.get(key);
    if (variant === undefined) continue;
    const policy = location === SHOP ? variant.shop : variant.godown;
    states[location][stockStateOf(quantity, policy.point)] += 1;
    units += quantity;
  }

  logger.log(
    `Plan: ${istDate(plan.firstDay)} to ${istDate(plan.endMs)} (${String(plan.events.length)} events)`,
  );
  logger.log(`  catalog: ${String(ARTICLES.length)} articles, ${String(catalog.length)} variants`);
  logger.log(
    `  sales: ${String(plan.sales.size)} (${[...saleStates].map(([state, n]) => `${state} ${String(n)}`).join(', ')}), ` +
      `${String(pairs)} pairs, ${formatPaise(revenue)}`,
  );
  logger.log(
    `  purchase orders: ${String(plan.orders.size)} (${[...orderStates].map(([state, n]) => `${state} ${String(n)}`).join(', ')}), ` +
      `${String(count('receive'))} receipt(s), ${String(count('po-return'))} return(s) to supplier`,
  );
  logger.log(
    `  transfers: ${String(count('transfer'))}, adjustments: ${String(count('adjust'))}, ` +
      `customers: ${String(count('customer'))}, min-stock updates: ${String(count('policy'))}`,
  );
  logger.log(
    `  stock now: ${String(units)} units. Shop ${JSON.stringify(states[SHOP])}, Godown ${JSON.stringify(states[GODOWN])}`,
  );
  logger.log(
    `  stock alerts raised: shop ${String(plan.alerts[SHOP])}, godown ${String(plan.alerts[GODOWN])}`,
  );
}

/* -------------------------------------------------------------------------- */
/* Running it                                                                 */
/* -------------------------------------------------------------------------- */

function parseArgs(argv: readonly string[]): { code: string | null; dryRun: boolean } {
  // `pnpm run x -- a` forwards the separator itself, so drop a bare `--`.
  const args = argv
    .slice(2)
    .map((arg) => arg.trim())
    .filter((arg) => arg !== '' && arg !== '--');
  return {
    code: args.find((arg) => !arg.startsWith('--')) ?? null,
    dryRun: args.includes('--dry-run'),
  };
}

const PASSWORD_ENV = 'STOCKER_SEED_PASSWORD';
const DEFAULT_PASSWORD = 'StepDev2026';

async function main(): Promise<void> {
  const logger = new Logger('SeedDemo');

  if (!assertSafeScriptEnvironment(logger, 'Seeding a demo history')) {
    process.exit(1);
  }
  const { code, dryRun } = parseArgs(process.argv);
  if (code === null) {
    logger.error(
      'Usage: pnpm --filter @stocker/api seed:demo -- <company-code> [--dry-run]\n' +
        'Create the company first: pnpm --filter @stocker/api seed:dev-company -- DEMO Demo Footwear',
    );
    process.exit(1);
  }

  const startedAt = Date.now();
  const endMs = startedAt - END_MARGIN_MS;
  const catalog = buildCatalog();
  const plan = planHistory(catalog, endMs);
  describePlan(logger, plan, catalog);
  if (dryRun) {
    logger.log('Dry run: nothing was written.');
    return;
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
    logger: ['log', 'warn', 'error'],
  });

  try {
    const model = <T>(name: string): Model<T> => app.get<Model<T>>(getModelToken(name));
    const companyModel = model<CompanyDocument>(Company.name);
    const membershipModel = model<CompanyMembershipDocument>(CompanyMembership.name);
    const userModel = model<UserDocument>(User.name);
    const productModel = model<ProductDocument>(Product.name);
    const variantModel = model<ProductVariantDocument>(ProductVariant.name);
    const brandModel = model<BrandDocument>(Brand.name);
    const categoryModel = model<CategoryDocument>(Category.name);
    const inventoryModel = model<InventoryDocument>(Inventory.name);
    const movementModel = model<InventoryMovementDocument>(InventoryMovement.name);
    const transferModel = model<StockTransferDocument>(StockTransfer.name);
    const orderModel = model<PurchaseOrderDocument>(PurchaseOrder.name);
    const receiptModel = model<PurchaseReceiptDocument>(PurchaseReceipt.name);
    const purchaseReturnModel = model<PurchaseReturnDocument>(PurchaseReturn.name);
    const supplierModel = model<SupplierDocument>(Supplier.name);
    const customerModel = model<CustomerDocument>(Customer.name);
    const saleModel = model<SaleDocument>(Sale.name);
    const auditModel = model<AuditLogDocument>(AuditLog.name);
    const notificationModel = model<NotificationDocument>(Notification.name);

    const transactions = app.get(TransactionService);
    if (!transactions.isSupported()) {
      const capability = transactions.getCapability();
      logger.error(
        'This MongoDB deployment does not support transactions, so no stock can move.\n' +
          `Detected: ${capability.topology}, MongoDB ${capability.serverVersion}.`,
      );
      process.exit(1);
    }

    const company = await companyModel.findOne({ code: code.trim().toUpperCase() }).exec();
    if (company === null) {
      logger.error(
        `No company with code "${code}". Create it first:\n` +
          `  pnpm --filter @stocker/api seed:dev-company -- ${code.trim().toUpperCase()} Demo Footwear`,
      );
      process.exit(1);
    }
    const companyId = company._id;

    const existing = await Promise.all([
      productModel.countDocuments({ company: companyId }).exec(),
      inventoryModel.countDocuments({ company: companyId }).exec(),
      saleModel.countDocuments({ company: companyId }).exec(),
      orderModel.countDocuments({ company: companyId }).exec(),
    ]);
    if (existing.some((n) => n > 0)) {
      logger.error(
        `"${company.name}" already has data (products ${String(existing[0])}, stock positions ` +
          `${String(existing[1])}, sales ${String(existing[2])}, purchase orders ${String(existing[3])}). ` +
          'Refusing to seed over it: use a fresh company.',
      );
      process.exit(1);
    }

    /* --- people ------------------------------------------------------------ */

    const memberships = await membershipModel
      .find({ company: companyId })
      .sort({ createdAt: 1 })
      .exec();
    const starter = (role: CompanyRole) =>
      memberships.find((membership) => membership.role === role && membership.isActive);
    const adminMembership = starter(CompanyRole.ADMIN);
    const manager1 = starter(CompanyRole.MANAGER);
    const staff1 = starter(CompanyRole.STAFF);
    if (adminMembership === undefined || manager1 === undefined || staff1 === undefined) {
      logger.error(
        `"${company.name}" needs an admin, a manager and a staff member. Run seed:dev-company first.`,
      );
      process.exit(1);
    }

    const userOf = async (id: Types.ObjectId): Promise<AuthUser> => {
      const user = await userModel.findById(id).exec();
      if (user === null) throw new Error('A membership points at a user that does not exist.');
      return toAuthUser(user);
    };

    const context: CompanyContext = {
      id: companyId.toString(),
      code: company.code,
      name: company.name,
      membership: { id: adminMembership._id.toString(), role: CompanyRole.ADMIN },
    };
    const people = new Map<ActorKey, { user: AuthUser; membershipId: string }>();
    people.set('admin', {
      user: await userOf(adminMembership.user),
      membershipId: adminMembership._id.toString(),
    });
    people.set('manager1', {
      user: await userOf(manager1.user),
      membershipId: manager1._id.toString(),
    });
    people.set('staff1', { user: await userOf(staff1.user), membershipId: staff1._id.toString() });

    const supplied = process.env[PASSWORD_ENV];
    const password = supplied !== undefined && supplied !== '' ? supplied : DEFAULT_PASSWORD;
    const membershipsService = app.get(MembershipsService);
    const admin = people.get('admin')!.user;
    for (const extra of EXTRA_MEMBERS) {
      const created = await membershipsService.create(context, admin, {
        name: extra.name,
        role: extra.role,
        password,
      });
      people.set(extra.key, {
        user: await userOf(new Types.ObjectId(created.user.id)),
        membershipId: created.id,
      });
      logger.log(`  member ${created.username} (${extra.name}, ${extra.role})`);
    }
    const actor = (key: ActorKey): AuthUser => {
      const person = people.get(key);
      if (person === undefined) throw new Error(`No member for ${key}`);
      return person.user;
    };

    /* --- backdating ---------------------------------------------------------- */

    const STAMPED: readonly { collection: Collection; fields: readonly string[] }[] = [
      { collection: movementModel.collection, fields: ['createdAt'] },
      { collection: auditModel.collection, fields: ['createdAt'] },
      { collection: notificationModel.collection, fields: ['createdAt', 'updatedAt'] },
      { collection: transferModel.collection, fields: ['createdAt'] },
      { collection: receiptModel.collection, fields: ['createdAt', 'receivedAt'] },
      { collection: purchaseReturnModel.collection, fields: ['createdAt', 'returnedAt'] },
      {
        collection: saleModel.collection,
        fields: [
          'createdAt',
          'updatedAt',
          'confirmedAt',
          'cancelledAt',
          'fulfillment.at',
          'returnRecord.at',
        ],
      },
      {
        collection: orderModel.collection,
        fields: ['createdAt', 'updatedAt', 'submittedAt', 'cancelledAt'],
      },
      { collection: inventoryModel.collection, fields: ['createdAt', 'updatedAt'] },
      { collection: customerModel.collection, fields: ['createdAt', 'updatedAt'] },
      { collection: supplierModel.collection, fields: ['createdAt', 'updatedAt'] },
      { collection: productModel.collection, fields: ['createdAt', 'updatedAt'] },
      { collection: variantModel.collection, fields: ['createdAt', 'updatedAt'] },
      { collection: brandModel.collection, fields: ['createdAt', 'updatedAt'] },
      { collection: categoryModel.collection, fields: ['createdAt', 'updatedAt'] },
      { collection: membershipModel.collection, fields: ['createdAt', 'updatedAt'] },
    ];

    /**
     * Moves everything an event wrote back to the moment it happened.
     *
     * Every timestamp written during the event is at or after `since`; every
     * earlier event's timestamps have already been moved into the past, before
     * `since`. So "at or after `since`" is exactly this event's work, whatever
     * collections and fields it touched. The native driver writes the values
     * as given: Mongoose would otherwise stamp `updatedAt` with now.
     */
    const stamp = async (at: Date, since: Date): Promise<void> => {
      await Promise.all(
        STAMPED.flatMap(({ collection, fields }) =>
          fields.map((field) =>
            collection.updateMany(
              { company: companyId, [field]: { $gte: since } },
              { $set: { [field]: at } },
            ),
          ),
        ),
      );
    };

    const run = async <T>(at: number, work: () => Promise<T>): Promise<T> => {
      // A minute of slack for the database's clock: still far after any backdated time.
      const since = new Date(Date.now() - MS_MINUTE);
      const result = await work();
      await stamp(new Date(at), since);
      return result;
    };

    /* --- catalog and suppliers ----------------------------------------------- */

    const setupAt = plan.firstDay + 9 * MS_HOUR - 2 * MS_DAY;
    const brands = app.get(BrandsService);
    const categories = app.get(CategoriesService);
    const products = app.get(ProductsService);
    const suppliers = app.get(SuppliersService);

    const variantIds = new Map<string, string>();
    const supplierIds: string[] = [];

    await run(setupAt, async () => {
      const brandIds = new Map<string, string>();
      for (const name of BRANDS) {
        const created = await brands.create(context, admin, { name });
        brandIds.set(name, created._id.toString());
      }
      const categoryIds = new Map<string, string>();
      for (const name of CATEGORIES) {
        const created = await categories.create(context, admin, { name });
        categoryIds.set(name, created._id.toString());
      }

      for (const article of ARTICLES) {
        const variants = catalog.filter((variant) => variant.article === article);
        const basePaise = article.mrp * 100;
        const created = await products.create(context, admin, {
          articleNo: article.articleNo,
          articleName: article.articleName,
          ...(article.description === undefined ? {} : { description: article.description }),
          brand: brandIds.get(article.brand) ?? '',
          category: categoryIds.get(article.category) ?? '',
          basePurchasePricePaise: Math.round(basePaise * 0.7),
          baseSellingPricePaise: basePaise,
          unit: article.unit ?? ProductUnit.PAIR,
          variants: variants.map((variant) => ({
            size: variant.size,
            color: variant.color,
            sizeType: variant.sizeType,
            ...(variant.mrpPaise === basePaise
              ? {}
              : {
                  sellingPriceOverridePaise: variant.mrpPaise,
                  purchasePriceOverridePaise: variant.costPaise,
                }),
          })),
        });
        for (const view of created.variants) {
          variantIds.set(
            variantKey(article.articleNo, view.size ?? '', view.color ?? '', view.sizeType),
            view.id,
          );
        }
      }

      for (const spec of SUPPLIERS) {
        const created = await suppliers.create(context, admin, {
          name: spec.name,
          contactPerson: spec.contactPerson,
          phone: spec.phone,
          ...(spec.email === undefined ? {} : { email: spec.email }),
          ...(spec.address === undefined ? {} : { address: spec.address }),
          ...(spec.notes === undefined ? {} : { notes: spec.notes }),
          contacts: spec.contacts,
        });
        supplierIds.push(created._id.toString());
        if (spec.inactive === true) {
          await suppliers.setStatus(context, admin, created._id.toString(), false);
        }
      }
    });

    const missing = catalog.filter((variant) => !variantIds.has(variant.key));
    if (missing.length > 0) {
      throw new Error(`Variants not created: ${missing.map((variant) => variant.key).join(', ')}`);
    }
    logger.log(
      `  catalog: ${String(ARTICLES.length)} articles, ${String(variantIds.size)} variants; ` +
        `${String(supplierIds.length)} suppliers`,
    );

    // The company and its people predate the history.
    await companyModel.collection.updateOne(
      { _id: companyId },
      { $set: { createdAt: new Date(setupAt - 2 * MS_DAY) } },
    );
    await membershipModel.collection.updateMany(
      { company: companyId },
      { $set: { createdAt: new Date(setupAt), updatedAt: new Date(setupAt) } },
    );
    await membershipModel.collection.updateOne(
      { _id: new Types.ObjectId(people.get('staff2')!.membershipId) },
      { $set: { createdAt: new Date(plan.firstDay + STAFF2_JOINS * MS_DAY + 9 * MS_HOUR) } },
    );

    /* --- the history --------------------------------------------------------- */

    const inventory = app.get(InventoryWriteService);
    const orders = app.get(PurchaseOrdersService);
    const receiving = app.get(PurchaseReceivingService);
    const purchaseReturns = app.get(PurchaseReturnsService);
    const customers = app.get(CustomersService);
    const sales = app.get(SalesService);
    const fulfilment = app.get(SalesFulfillmentService);

    const id = (key: string): string => {
      const value = variantIds.get(key);
      if (value === undefined) throw new Error(`No variant for ${key}`);
      return value;
    };
    const customerIds = new Map<number, string>();
    const orderIds = new Map<number, { id: string; items: Map<string, string> }>();
    const saleIds = new Map<number, string>();
    const policyOf = (key: string, location: InventoryLocation): Policy => {
      const variant = catalog.find((candidate) => candidate.key === key);
      if (variant === undefined) throw new Error(`No plan for ${key}`);
      return location === SHOP ? variant.shop : variant.godown;
    };
    const iso = (ms: number): string => new Date(ms).toISOString();

    let done = 0;
    let keySeq = 0;
    const key = (kind: string): string => {
      keySeq += 1;
      return `demo-${kind}-${String(keySeq)}`;
    };

    for (const event of plan.events) {
      await run(event.at, async () => {
        const who = actor(event.actor);
        switch (event.kind) {
          case 'opening': {
            for (let start = 0; start < event.lines.length; start += 50) {
              await inventory.recordOpeningStock(context, who, {
                lines: event.lines.slice(start, start + 50).map((line) => ({
                  variant: id(line.key),
                  location: line.location,
                  quantity: line.quantity,
                })),
                note: event.note,
                idempotencyKey: key('opening'),
              });
            }
            break;
          }
          case 'policy': {
            const positions = await inventoryModel
              .find({
                company: companyId,
                variant: {
                  $in: event.positions.map((position) => new Types.ObjectId(id(position.key))),
                },
              })
              .select('_id variant location')
              .lean()
              .exec();
            const byPosition = new Map(
              positions.map((position) => [
                `${position.variant.toString()}@${position.location}`,
                position._id,
              ]),
            );
            for (let start = 0; start < event.positions.length; start += 8) {
              await Promise.all(
                event.positions.slice(start, start + 8).map(async (position) => {
                  const inventoryId = byPosition.get(`${id(position.key)}@${position.location}`);
                  if (inventoryId === undefined)
                    throw new Error(`No stock position for ${position.key}`);
                  const policy = policyOf(position.key, position.location);
                  const variant = catalog.find((candidate) => candidate.key === position.key);
                  await inventory.updateReorderSettings(context, who, inventoryId.toString(), {
                    reorderPoint: policy.point,
                    reorderTarget: policy.target,
                    // Alerts for what the shop still buys; a dropped colour stays quiet.
                    isReorderEnabled: variant?.discontinued !== true,
                  });
                }),
              );
            }
            break;
          }
          case 'transfer': {
            await inventory.transferStockBatch(context, who, {
              fromLocation: event.from,
              toLocation: event.to,
              lines: event.lines.map((line) => ({
                variant: id(line.key),
                quantity: line.quantity,
              })),
              reason: event.reason,
              idempotencyKey: key('transfer'),
            });
            break;
          }
          case 'adjust': {
            await inventory.adjustStock(context, who, {
              variant: id(event.key),
              location: event.location,
              physicalQuantity: event.physical,
              reason: event.reason,
              idempotencyKey: key('adjust'),
            });
            break;
          }
          case 'po': {
            const created = await orders.create(context, who, {
              supplier: supplierIds[event.supplier]!,
              items: event.lines.map((line) => ({
                variant: id(line.key),
                orderedQuantity: line.quantity,
                unitPurchasePricePaise: line.unitPaise,
              })),
              orderDate: iso(event.at),
              expectedDate: iso(event.expectedAt),
              ...(event.supplierReference === undefined
                ? {}
                : { supplierReference: event.supplierReference }),
              ...(event.notes === undefined ? {} : { notes: event.notes }),
            });
            const items = new Map(
              created.items.map((item) => [item.variant.toString(), item._id.toString()]),
            );
            orderIds.set(event.ref, { id: created._id.toString(), items });
            if (event.submit) await orders.submit(context, who, created._id.toString());
            break;
          }
          case 'po-cancel': {
            await orders.cancel(context, who, orderIds.get(event.ref)!.id);
            break;
          }
          case 'receive': {
            const order = orderIds.get(event.ref)!;
            await receiving.receive(context, who, order.id, {
              location: event.location,
              lines: event.lines.map((line) => ({
                purchaseOrderItem: order.items.get(id(line.key))!,
                quantity: line.quantity,
              })),
              idempotencyKey: key('receipt'),
              ...(event.notes === undefined ? {} : { notes: event.notes }),
            });
            break;
          }
          case 'po-return': {
            const order = orderIds.get(event.ref)!;
            await purchaseReturns.returnToSupplier(context, who, order.id, {
              location: event.location,
              lines: event.lines.map((line) => ({
                purchaseOrderItem: order.items.get(id(line.key))!,
                quantity: line.quantity,
              })),
              idempotencyKey: key('purchase-return'),
              reason: event.reason,
            });
            break;
          }
          case 'customer': {
            const spec = CUSTOMERS[event.index]!;
            const created = await customers.create(context, who, {
              name: spec.name,
              phone: customerPhone(event.index),
              ...(spec.email === undefined ? {} : { email: spec.email }),
              ...(spec.address === undefined ? {} : { address: spec.address }),
              ...(spec.notes === undefined ? {} : { notes: spec.notes }),
            });
            customerIds.set(event.index, created._id.toString());
            break;
          }
          case 'sale': {
            const customer = event.customer === null ? undefined : customerIds.get(event.customer);
            if (event.customer !== null && customer === undefined) {
              throw new Error('A sale names a customer that was not created.');
            }
            const sale = await sales.create(context, who, {
              ...(customer === undefined ? {} : { customer }),
              items: event.lines.map((line) => ({
                variant: id(line.key),
                quantity: line.quantity,
                unitSellingPricePaise: line.unitPaise,
              })),
              orderDate: iso(event.at),
              ...(event.notes === undefined ? {} : { notes: event.notes }),
            });
            saleIds.set(event.ref, sale._id.toString());
            if (event.outcome !== 'draft') await sales.confirm(context, who, sale._id.toString());
            if (event.outcome === 'fulfilled') {
              await fulfilment.fulfil(context, who, sale._id.toString(), {
                location: event.location,
                idempotencyKey: key('fulfil'),
              });
            }
            break;
          }
          case 'sale-cancel': {
            await sales.cancel(context, who, saleIds.get(event.ref)!);
            break;
          }
          case 'sale-return': {
            await fulfilment.returnSale(context, who, saleIds.get(event.ref)!, {
              location: event.location,
              idempotencyKey: key('sale-return'),
              ...(event.notes === undefined ? {} : { notes: event.notes }),
            });
            break;
          }
          case 'deactivate': {
            const person = people.get(event.member)!;
            await membershipsService.update(context, who, person.membershipId, { isActive: false });
            break;
          }
        }
      });

      done += 1;
      if (done % 50 === 0 || done === plan.events.length) {
        const seconds = Math.round((Date.now() - startedAt) / 1000);
        logger.log(
          `  ${String(done)}/${String(plan.events.length)} events (${istDate(event.at)}), ${String(seconds)}s`,
        );
      }
    }

    // Alerts older than two days have been seen.
    await notificationModel.collection.updateMany(
      { company: companyId, createdAt: { $lt: new Date(plan.endMs - 2 * MS_DAY) } },
      [{ $set: { isRead: true, readAt: { $add: ['$createdAt', 3 * MS_HOUR] } } }],
    );

    /* --- checking it ----------------------------------------------------------- */

    const positions = await inventoryModel.find({ company: companyId }).lean().exec();
    const keyOf = new Map([...variantIds].map(([variant, value]) => [value, variant]));
    let mismatches = 0;
    for (const position of positions) {
      const planned =
        plan.stock.get(
          positionKey(keyOf.get(position.variant.toString()) ?? '?', position.location),
        ) ?? 0;
      if (planned !== position.quantity) mismatches += 1;
    }
    if (mismatches > 0) {
      logger.warn(`${String(mismatches)} stock position(s) differ from the plan.`);
    } else {
      logger.log(`  check: all ${String(positions.length)} stock positions match the plan`);
    }

    const [saleCount, orderCount, movementCount, notificationCount] = await Promise.all([
      saleModel.countDocuments({ company: companyId }).exec(),
      orderModel.countDocuments({ company: companyId }).exec(),
      movementModel.countDocuments({ company: companyId }).exec(),
      notificationModel.countDocuments({ company: companyId }).exec(),
    ]);
    logger.log(
      `Done in ${String(Math.round((Date.now() - startedAt) / 1000))}s: ${String(saleCount)} sales, ` +
        `${String(orderCount)} purchase orders, ${String(movementCount)} stock movements, ` +
        `${String(notificationCount)} notifications.`,
    );
    logger.log(
      `Log in with company code ${company.code}: admin01, manager01, manager02, staff01, staff02 ` +
        `(staff03 is deactivated). Password: ${supplied !== undefined && supplied !== '' ? `$${PASSWORD_ENV}` : DEFAULT_PASSWORD}`,
    );
  } catch (error: unknown) {
    if (error instanceof AppException) {
      logger.error(`${error.message}`);
      process.exit(1);
    }
    throw error;
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  new Logger('SeedDemo').error(
    'Seeding failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});
