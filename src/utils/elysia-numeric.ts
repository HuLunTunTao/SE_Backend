// Elysia 1.4 的 t.Numeric 在 Bun 1.3 上解码路径参数时会抛出
// “Attempting to change configurable attribute of unconfigurable property”，
// 使所有 :id 路由返回 500。这里在路由注册前换成等价的字符串转数字。

import { Type } from '@sinclair/typebox';
import { TypeCompiler } from '@sinclair/typebox/compiler';
import { t } from 'elysia';

type NumericOptions = {
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
};

const NUMERIC_PATTERN = '^-?(?:0|[1-9]\\d*)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?$';

let installed = false;

export function installSafeElysiaNumeric(): void {
  if (installed) return;
  installed = true;

  t.Numeric = ((property?: NumericOptions) => {
    const schema = Type.Number(property ?? {});
    const checker = TypeCompiler.Compile(schema);
    return t
      .Transform(
        t.Union([t.String({ pattern: NUMERIC_PATTERN }), t.Number()]),
      )
      .Decode((value: string | number) => {
        const number = typeof value === 'number' ? value : Number(value);
        if (!checker.Check(number)) {
          const bounds = [
            property?.minimum !== undefined ? `>= ${property.minimum}` : '',
            property?.maximum !== undefined ? `<= ${property.maximum}` : '',
          ].filter((part) => part.length > 0);
          throw new Error(
            bounds.length > 0 ? `Expected number ${bounds.join(' and ')}` : 'Expected number',
          );
        }
        return number;
      })
      .Encode((value: number) => value);
  }) as typeof t.Numeric;
}

installSafeElysiaNumeric();
