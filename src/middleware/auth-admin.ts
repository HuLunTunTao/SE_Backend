import { FIRST_ADMIN } from "../config/env";
import type { CheckInputError } from "../utils/errors";
import { unimplemented, type Result } from "../utils/result";
import { hashPassword, verifyPassword } from "./auth-shared";



function checkFrontEndInput(username: string, password: string): Result<boolean, CheckInputError> {
  if (!/^[a-zA-Z0-9_]+$/.test(username)) return { ok: false, error: 'invalid_username' };
  if (!/^[a-zA-Z0-9@#$]+$/.test(password)) return { ok: false, error: 'invalid_password' };
  return { ok: true, value: true };
}

function hasNewAdminAccount(): boolean {
  unimplemented();
}

function isFirstAdmin(username: string, password: string): boolean {
  if (hasNewAdminAccount()) {
    return false;
  }
  return username === FIRST_ADMIN.username && password === FIRST_ADMIN.password;
}