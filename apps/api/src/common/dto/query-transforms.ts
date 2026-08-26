import { Transform, Type, type TransformFnParams } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

/**
 * The one definition of a boolean query parameter.
 *
 * ================= WHY THIS FILE EXISTS =================
 * This decorator was written three times — once each in the catalog, purchasing
 * and sales DTOs — with identical bodies. All three were correct, which is
 * exactly what makes it dangerous: the next person to find an edge case fixes
 * one copy, the other two keep the bug, and the difference shows up as a filter
 * that returns the wrong half of a list in two modules out of three.
 *
 * The original bug it guards against is worth restating, because it is not
 * obvious and it shipped once already. The global ValidationPipe runs with
 * `enableImplicitConversion: true`, and class-transformer applies that BEFORE
 * any `@Transform`. For a property whose reflected type is `Boolean`, implicit
 * conversion is a truthy cast — so the string `'false'` becomes `true`, and
 * `?isActive=false` silently means "active". It validated cleanly and returned
 * precisely the wrong rows.
 *
 * `@Type(() => String)` is therefore load-bearing, not decoration: it makes the
 * implicit step a harmless stringify so the parse below can do the real work.
 * ========================================================
 */

/**
 * Accepts ONLY `true` and `false`, in exactly that spelling.
 *
 * Anything else is left alone and fails `@IsBoolean()` with a 400. That
 * strictness is deliberate: `'1'`, `'yes'`, `'TRUE'` and `''` are all things a
 * caller might mean several different ways, and guessing at them is how a
 * filter ends up meaning the opposite of what was typed. A rejected request
 * tells the caller they were ambiguous; a guessed one does not.
 */
export function booleanFromQuery({ value }: TransformFnParams): unknown {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/**
 * The decorators an optional boolean query parameter needs, in this order.
 *
 * Order matters: `@Type` must be registered before `@Transform`, and
 * `@IsBoolean` must run after both.
 */
export function BooleanQueryParam(): PropertyDecorator {
  return function apply(target: object, key: string | symbol): void {
    IsOptional()(target, key);
    Type(() => String)(target, key);
    Transform(booleanFromQuery)(target, key);
    IsBoolean()(target, key);
  };
}
