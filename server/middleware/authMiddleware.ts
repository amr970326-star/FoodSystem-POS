import type { NextFunction, Request, Response } from 'express';
import { db } from '../db.ts';
import { verifySessionToken } from '../services/accountService.ts';
import type { AuthPayload } from '../services/accountService.ts';
import { validateStoreLicense } from '../services/licenseService.ts';
import { getUserActiveAllowedModules } from '../services/moduleAccessService.ts';

export interface AuthenticatedRequest extends Request {
  auth?: AuthPayload & {
    permissions: Record<string, boolean>;
    allowedModules: string[];
  };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول للمتابعة.' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'انتهت جلسة العمل. يرجى إعادة تسجيل الدخول.' });
    return;
  }

  const user = db
    .prepare(`SELECT id, status, role, store_id, permissions_json FROM users WHERE id = ?`)
    .get(payload.userId) as
    | { id: number; status: string; role: string; store_id: number | null; permissions_json: string }
    | undefined;

  if (!user || user.status !== 'active') {
    res.status(403).json({ error: 'تم إيقاف هذا الحساب أو لم يعد نشطاً.' });
    return;
  }

  let permissions: Record<string, boolean> = {};
  try {
    permissions = JSON.parse(user.permissions_json || '{}');
  } catch {
    permissions = {};
  }

  const allowedModules = user.role === 'super_admin' ? [] : getUserActiveAllowedModules(user.id);

  req.auth = { ...payload, role: user.role as AuthPayload['role'], storeId: user.store_id, permissions, allowedModules };
  next();
}

export function requireSuperAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.auth || req.auth.role !== 'super_admin') {
    res.status(403).json({ error: 'صلاحية غير كافية: هذه اللوحة مخصصة للمدير الرئيسي فقط.' });
    return;
  }
  next();
}

export function requireActiveStore(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.auth || req.auth.role === 'super_admin' || !req.auth.storeId) {
    res.status(403).json({ error: 'هذا المسار مخصص لحسابات المحلات فقط.' });
    return;
  }
  if (!req.auth.allowedModules || req.auth.allowedModules.length === 0) {
    res.status(403).json({
      error: 'لا توجد أي منظومة مخصصة لهذا الحساب. يرجى التواصل مع المدير الرئيسي.',
      noModulesAssigned: true,
    });
    return;
  }
  try {
    const lic = validateStoreLicense(req.auth.storeId);
    if (!lic.valid) {
      res.status(403).json({ error: lic.reason || 'الترخيص غير صالح.', licenseInvalid: true });
      return;
    }
    next();
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'تعذر التحقق من الترخيص.' });
  }
}
