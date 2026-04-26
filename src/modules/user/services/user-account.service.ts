// 用户账号 service —— 登录（微信 code 换 openId）、登出、资料读写。
// 课程作业说明：业务实现请按照各 TODO 注释自行补全；此处仅给签名与状态机注释。
//
// 等所有 TODO 填实后，请把下面这行 eslint-disable 移除。
/* eslint-disable @typescript-eslint/require-await */

import type { Result } from '../../../utils/result';
import { unimplemented } from '../../../utils/result';
import type { UserId } from '../../../utils/ids';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { UserProfileDto, UserProfileUpdateInput, UserProfileUpdatedDto } from '../dto';

// ─── 资料 ────────────────────────────────────────────────────────────

/**
 * 获取当前登录用户的完整资料。
 *
 * TODO：
 *  1) prisma.user.findUnique({ where: { id: userId } })
 *  2) null → 'not_found'（理论上不会触发，因为 token 已校验存在；但兜底）
 *  3) 处于非 banned 状态时 banned_reason / banned_until 一律返回 null
 *  4) 时间字段统一转 Unix 秒
 */
export async function getUserProfile(
  _userId: UserId,
): Promise<Result<UserProfileDto, 'not_found' | 'internal_error'>> {
  return unimplemented();
}

/**
 * 修改昵称 / 头像 / 联系方式。
 *
 * TODO：
 *  1) 字段级校验：nickname 若提供必须非空字符串；avatar / contact 允许空串（视为清空 → null）
 *  2) banned 用户禁止修改资料？按团队约定决定；暂不限制（管理员能看见原昵称）
 *  3) prisma.user.update({ where: { id: userId }, data: { ... } })
 *  4) 仅返回此次更新后稳定的展示字段（见 UserProfileUpdatedDto）
 */
export async function updateUserProfile(
  _actor: AuthenticatedUser,
  _input: UserProfileUpdateInput,
): Promise<Result<UserProfileUpdatedDto, 'invalid_params' | 'not_found' | 'internal_error'>> {
  return unimplemented();
}
