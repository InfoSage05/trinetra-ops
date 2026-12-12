import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { verifyPassword, type SessionClaims } from "@/lib/auth";
import { phone as phoneSchema } from "@/lib/validation";

export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;
/** Per-IP limit: this many wrong logins from one address within the window blocks that address for the rest of it. */
export const MAX_FAILED_LOGINS_PER_IP = 10;

async function recentIpFailures(ip: string, now: Date): Promise<number> {
  return prisma.loginFailure.count({ where: { ip, createdAt: { gt: new Date(now.getTime() - LOCKOUT_MINUTES * 60_000) } } });
}

const GENERIC_ERROR = "Wrong phone number or password.";
// Comparing against a dummy hash keeps response time similar whether or not the number exists.
const DUMMY_HASH = bcrypt.hashSync("timing-equaliser", 4);

export type AuthResult = { ok: true; claims: SessionClaims } | { ok: false; error: string };

export async function authenticate(rawPhone: string, password: string, now: Date = new Date(), ip?: string): Promise<AuthResult> {
  if (ip && (await recentIpFailures(ip, now)) >= MAX_FAILED_LOGINS_PER_IP) {
    return { ok: false, error: `Too many wrong attempts from this device. Try again in ${LOCKOUT_MINUTES} minutes.` };
  }
  const result = await checkCredentials(rawPhone, password, now);
  if (!result.ok && ip) await prisma.loginFailure.create({ data: { ip, createdAt: now } });
  if (result.ok && ip) await prisma.loginFailure.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 24 * 3_600_000) } } });
  return result;
}

async function checkCredentials(rawPhone: string, password: string, now: Date): Promise<AuthResult> {
  const parsed = phoneSchema.safeParse(rawPhone);
  const user = parsed.success ? await prisma.user.findUnique({ where: { phone: parsed.data } }) : null;

  if (!user || !user.isActive) {
    await verifyPassword(password, DUMMY_HASH);
    return { ok: false, error: GENERIC_ERROR };
  }

  if (user.lockedUntil && user.lockedUntil > now) {
    const minutes = Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 60_000);
    return { ok: false, error: `Too many wrong attempts. Try again in ${minutes} minute(s).` };
  }

  if (!(await verifyPassword(password, user.passwordHash))) {
    // Atomic increment: parallel guesses must each be counted, or the lockout can be outrun.
    const updated = await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: { increment: 1 } } });
    const lock = updated.failedLoginCount >= MAX_FAILED_LOGINS;
    if (lock) {
      await prisma.user.update({ where: { id: user.id }, data: { lockedUntil: new Date(now.getTime() + LOCKOUT_MINUTES * 60_000) } });
    }
    return { ok: false, error: lock ? `Too many wrong attempts. Try again in ${LOCKOUT_MINUTES} minute(s).` : GENERIC_ERROR };
  }

  if (user.failedLoginCount > 0 || user.lockedUntil) {
    await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null } });
  }
  return { ok: true, claims: { userId: user.id, role: user.role, sessionVersion: user.sessionVersion } };
}
