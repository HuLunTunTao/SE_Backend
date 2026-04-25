import { Elysia, status } from 'elysia';

import { buildErrorResponse } from '../utils/api-response';

export interface PasswordPolicyOptions {
  field: string;
}

function hasStringField(value: unknown, field: string): value is Record<string, string> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  return typeof (value as Record<string, unknown>)[field] === 'string';
}

export function satisfiesPasswordPolicy(password: string): boolean {
  return /[A-Za-z]/u.test(password) && /\d/u.test(password);
}

/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types */
export function createPasswordPolicyPlugin() {
  return new Elysia().macro({
    passwordPolicy(options: PasswordPolicyOptions | false) {
      if (options === false) {
        return;
      }

      return {
        beforeHandle({ body }) {
          if (!hasStringField(body, options.field)) {
            return status(400, buildErrorResponse('invalid_params'));
          }

          const password = body[options.field];

          if (password === undefined) {
            return status(400, buildErrorResponse('invalid_params'));
          }

          if (!satisfiesPasswordPolicy(password)) {
            return status(400, buildErrorResponse('invalid_params'));
          }

          return;
        },
      };
    },
  });
}
/* eslint-enable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types */
