import { Request, Response, NextFunction } from 'express';
import { getUser } from '@services/userServices';

export const isSuperAdmin = async (req: Request, res: Response, next: NextFunction) => {
  const userid = req.userId;

  if (!userid) {
    return res.status(404).json({ message: 'forbidden' });
  }

  try {
    const user = await getUser(userid);
    if (!['god', 'normal', 'advanced'].some((elem) => elem.includes(user?.admin?.mode as string))) {
      return res.status(404).json({ message: 'forbidden' });
    }
  } catch (error) {
    return res.status(400).json({ message: error });
  }
  next();
};

export const isAdmin = async (req: Request, res: Response, next: NextFunction) => {
  const userid = req.userId;

  if (!userid) {
    return res.status(401).json({ message: 'User not authenticated' });
  }

  try {
    const user = await getUser(userid);

    // Allow both admin and superadmin roles
    if (user?.role !== 'admin' && user?.role !== 'superadmin') {
      return res.status(403).json({ message: 'Access denied. Admin role required.' });
    }

    // Check if user is a superadmin (god or advanced mode)
    const isSuperAdmin = user?.role === 'superadmin' || ['god', 'advanced'].includes(user?.admin?.mode || '');

    // If user is superadmin, allow access
    if (isSuperAdmin) {
      return next();
    }

    // Customer Success Managers and Leads handle campaign operations.
    const roleName = (user?.admin?.role?.name || '').trim().toLowerCase();
    const isCustomerSuccess =
      roleName === 'csm' || roleName === 'csl' || roleName.includes('customer success') || roleName.includes('cs lead');

    if (!isCustomerSuccess) {
      return res.status(403).json({ message: 'Access denied. Superadmin, CSM, or CSL role required.' });
    }

    next();
  } catch (error) {
    console.error('Error in isAdmin middleware:', error);
    return res.status(500).json({ message: 'Internal server error checking permissions' });
  }
};

export const isBdOrSuperadmin = async (req: Request, res: Response, next: NextFunction) => {
  const userid = req.userId;

  if (!userid) {
    return res.status(401).json({ message: 'User not authenticated' });
  }

  try {
    const user = await getUser(userid);

    const isSuperAdmin = user?.role === 'superadmin' || ['god', 'advanced'].includes(user?.admin?.mode || '');
    if (isSuperAdmin) return next();

    const roleName = (user?.admin?.role?.name || '').toLowerCase();
    const isBDorSales =
      roleName === 'bd' ||
      roleName.includes('business development') ||
      roleName === 'sales and marketing' ||
      roleName.includes('sales and marketing');
    const isCSMorCSL =
      roleName === 'csm' || roleName === 'csl' || roleName.includes('customer success') || roleName.includes('cs lead');

    if (!isBDorSales && !isCSMorCSL) {
      return res.status(403).json({ message: 'Access denied. BD, CSM, or superadmin role required.' });
    }

    next();
  } catch (error) {
    console.error('Error in isBDOrSuperadmin middleware:', error);
    return res.status(500).json({ message: 'Internal server error checking permissions' });
  }
};

/** Superadmins only: role superadmin, or admin mode god/advanced. Unlike isSuperAdmin, 'normal' mode is refused. */
export const isStrictSuperAdmin = async (req: Request, res: Response, next: NextFunction) => {
  if (!req.userId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    const user = await getUser(req.userId);
    const allowed = user?.role === 'superadmin' || ['god', 'advanced'].includes(user?.admin?.mode || '');
    if (!allowed) return res.status(403).json({ message: 'Access denied. Superadmin role required.' });
  } catch (error) {
    return res.status(400).json({ message: error });
  }

  return next();
};

export const isAnyAdmin = async (req: Request, res: Response, next: NextFunction) => {
  if (!req.userId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    const user = await getUser(req.userId);
    if (user?.role !== 'admin' && user?.role !== 'superadmin') {
      return res.status(403).json({ message: 'Access denied. Admin role required.' });
    }
  } catch (error) {
    return res.status(400).json({ message: error });
  }

  return next();
};
