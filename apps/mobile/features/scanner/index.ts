/**
 * Barcode scanning (Phase 9).
 *
 * The public surface is deliberately narrow. Consumers get a button, a sheet, a
 * result panel and the typed result — never the camera, never the reducer,
 * never `expo-camera`. The route screen reaches for `useScanner` and
 * `ScannerView`; nothing else needs to.
 */

export {
  ACCEPT_COOLDOWN_MS,
  createScanGate,
  isValidBarcode,
  normalizeBarcode,
  readBarcode,
  SAME_CODE_QUIET_MS,
  type ScanGate,
} from './barcode';

export {
  BarcodeCamera,
  CAMERA_SUPPORTED,
  isProductBarcodeFormat,
  SCANNER_BARCODE_TYPES,
  useAppForeground,
  useCameraPermission,
  type BarcodeCameraProps,
  type CameraPermission,
  type CameraPermissionApi,
} from './camera';

export { cancelScanFeedback, signalScanFailure, signalScanSuccess } from './feedback';

export { ManualBarcodeEntry, type ManualBarcodeEntryProps } from './manual-barcode-entry';

export { ScanButton, ScanIconButton, type ScanButtonProps } from './scan-button';

export { ScanFrame, type ScanFrameProps } from './scan-frame';

export {
  ScanActions,
  ScannedItem,
  ScannedStock,
  ScanResultPanel,
  type ScanActionsProps,
  type ScannedItemProps,
  type ScannedStockProps,
  type ScanResultPanelProps,
} from './scan-result';

export {
  CameraPermissionNotice,
  ScanNotice,
  type CameraPermissionNoticeProps,
  type ScanNoticeProps,
} from './scan-states';

export {
  INITIAL_SCANNER_STATE,
  isBlocking,
  scannedBarcode,
  scannerReducer,
  shouldRunCamera,
  type ScannerEvent,
  type ScannerState,
  type ScannerStatus,
} from './scanner-machine';

export { ScannerSheet, type ScannerSheetProps } from './scanner-sheet';

export { ScannerView, type ScannerViewProps } from './scanner-view';

export {
  BARCODE_FORMAT_LABEL,
  barcodeLookupSchema,
  barcodeProductSchema,
  barcodeVariantSchema,
  describeScan,
  isOperable,
  isScanContext,
  PRODUCT_BARCODE_FORMATS,
  SCAN_CONTEXT_HINT,
  SCAN_CONTEXT_TITLE,
  SCAN_CONTEXTS,
  toScanResult,
  type BarcodeLookup,
  type BarcodeProduct,
  type BarcodeScanResult,
  type BarcodeVariant,
  type NormalizedBarcode,
  type ProductBarcodeFormat,
  type ScanContext,
} from './types';

export {
  describeLookupFailure,
  useBarcodeLookup,
  type BarcodeLookupApi,
  type BarcodeLookupOutcome,
} from './use-barcode-lookup';

export { useScanner, type UseScannerApi, type UseScannerOptions } from './use-scanner';

export { fetchVariantByBarcode } from './api';

/* Chrome that sits on the camera preview; see `overlay-ink.ts` for why it is a
   literal rather than a theme token. */
export { OVERLAY_INK, OVERLAY_INK_OUTLINE, OVERLAY_RIPPLE } from './overlay-ink';
