import { NextFunction, Request, Response } from 'express';
import { prisma } from '@/src/prisma/prisma';
import {
  archiveField,
  createField,
  getCampaignFields,
  getClientFields,
  isTableKey,
  saveClientHidden,
  setFieldValue,
  setFieldValues,
  updateField,
} from './campaign-field.service';
import { CampaignFieldError } from './campaign-field.types';

const handleError = (res: Response, error: unknown, fallback: string) => {
  if (error instanceof CampaignFieldError) {
    return res.status(error.status).json({ message: error.message });
  }
  console.error(`${fallback}:`, error);
  return res.status(500).json({ message: fallback });
};

/**
 * Admins who run the campaign: superadmins, god / advanced mode admins, or admins assigned to it.
 * Same people as creator notes minus clients (notes let clients in; columns are admin-only).
 */
export const requireFieldsAccess = async (req: Request, res: Response, next: NextFunction) => {
  const { campaignId } = req.params;
  if (!req.userId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    const [campaign, user] = await Promise.all([
      prisma.campaign.findUnique({ where: { id: campaignId }, select: { id: true } }),
      prisma.user.findFirst({
        where: {
          id: req.userId,
          status: { not: 'deleted' },
          OR: [
            { role: 'superadmin' },
            { role: 'admin', admin: { mode: { in: ['god', 'advanced'] } } },
            { role: 'admin', admin: { campaignAdmin: { some: { campaignId } } } },
          ],
        },
        select: { id: true },
      }),
    ]);
    if (!user) return res.status(403).json({ message: 'Forbidden' });
    if (!campaign) return res.status(404).json({ message: 'Campaign not found' });
    return next();
  } catch (error) {
    return handleError(res, error, 'Error checking campaign column access');
  }
};

// GET /campaign/:campaignId/fields?table=masterlist
export const getFieldsHandler = async (req: Request, res: Response) => {
  const table = req.query.table ?? 'masterlist';
  if (!isTableKey(table)) return res.status(400).json({ message: 'Unknown table' });

  try {
    return res.status(200).json(await getCampaignFields(req.params.campaignId, table));
  } catch (error) {
    return handleError(res, error, 'Error fetching campaign columns');
  }
};

// GET /campaign/:campaignId/fields/client?table=masterlist  (client users of the campaign's company)
export const getClientFieldsHandler = async (req: Request, res: Response) => {
  const table = req.query.table ?? 'masterlist';
  if (!isTableKey(table)) return res.status(400).json({ message: 'Unknown table' });

  try {
    return res.status(200).json(await getClientFields(req.params.campaignId, table));
  } catch (error) {
    return handleError(res, error, 'Error fetching campaign columns');
  }
};

// POST /campaign/:campaignId/fields  { name, type, options, clientVisible? }
export const createFieldHandler = async (req: Request, res: Response) => {
  const { name, type, options, clientVisible } = req.body ?? {};
  try {
    return res
      .status(201)
      .json(await createField(req.params.campaignId, req.userId as string, { name, type, options, clientVisible }));
  } catch (error) {
    return handleError(res, error, 'Error creating column');
  }
};

// PATCH /campaign/:campaignId/fields/:fieldId  { name?, options? }
export const updateFieldHandler = async (req: Request, res: Response) => {
  const { name, options } = req.body ?? {};
  try {
    return res.status(200).json(await updateField(req.params.campaignId, req.params.fieldId, { name, options }));
  } catch (error) {
    return handleError(res, error, 'Error updating column');
  }
};

// DELETE /campaign/:campaignId/fields/:fieldId
export const archiveFieldHandler = async (req: Request, res: Response) => {
  try {
    await archiveField(req.params.campaignId, req.params.fieldId);
    return res.status(204).end();
  } catch (error) {
    return handleError(res, error, 'Error deleting column');
  }
};

// PUT /campaign/:campaignId/fields/:fieldId/values/:creatorId  { value }
export const setValueHandler = async (req: Request, res: Response) => {
  const { campaignId, fieldId, creatorId } = req.params;
  try {
    const value = await setFieldValue(campaignId, fieldId, creatorId, req.body?.value, req.userId as string);
    return res.status(200).json({ fieldId, creatorId, value });
  } catch (error) {
    return handleError(res, error, 'Error saving value');
  }
};

// PUT /campaign/:campaignId/fields/:fieldId/values  { creatorIds: string[], value }
export const setValuesHandler = async (req: Request, res: Response) => {
  const { campaignId, fieldId } = req.params;
  try {
    const result = await setFieldValues(
      campaignId,
      fieldId,
      req.body?.creatorIds,
      req.body?.value,
      req.userId as string,
    );
    return res.status(200).json({ fieldId, ...result });
  } catch (error) {
    return handleError(res, error, 'Error saving values');
  }
};

// PUT /campaign/:campaignId/fields/views/:table/client-hidden  { clientHidden: string[] }
export const saveClientHiddenHandler = async (req: Request, res: Response) => {
  const { campaignId, table } = req.params;
  if (!isTableKey(table)) return res.status(400).json({ message: 'Unknown table' });

  try {
    return res
      .status(200)
      .json(await saveClientHidden(campaignId, table, req.body?.clientHidden, req.userId as string));
  } catch (error) {
    return handleError(res, error, 'Error saving client columns');
  }
};
