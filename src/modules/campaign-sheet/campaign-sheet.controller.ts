import { Request, Response } from 'express';
import { prisma } from '@/src/prisma/prisma';
import { SheetError, createOption, deleteOption, getSheet, setValue, updateOption } from './campaign-sheet.service';

const handleError = (res: Response, error: unknown, fallback: string) => {
  if (error instanceof SheetError) return res.status(error.status).json({ message: error.message });
  console.error(`${fallback}:`, error);
  return res.status(500).json({ message: fallback });
};

// Receipt status is internal finance info: admins only, not the campaign's clients.
export const getSheetHandler = async (req: Request, res: Response) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId }, select: { role: true } });
    const isAdmin = user?.role === 'admin' || user?.role === 'superadmin';
    return res.status(200).json(await getSheet(req.params.campaignId, isAdmin));
  } catch (error) {
    return handleError(res, error, 'Error loading sheet data');
  }
};

export const createOptionHandler = async (req: Request, res: Response) => {
  try {
    return res.status(201).json(await createOption(req.params.campaignId, req.body ?? {}));
  } catch (error) {
    return handleError(res, error, 'Error creating option');
  }
};

export const updateOptionHandler = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await updateOption(req.params.campaignId, req.params.optionId, req.body ?? {}));
  } catch (error) {
    return handleError(res, error, 'Error updating option');
  }
};

export const deleteOptionHandler = async (req: Request, res: Response) => {
  try {
    await deleteOption(req.params.campaignId, req.params.optionId);
    return res.status(204).send();
  } catch (error) {
    return handleError(res, error, 'Error deleting option');
  }
};

export const setValueHandler = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await setValue(req.params.campaignId, req.body ?? {}, req.userId as string));
  } catch (error) {
    return handleError(res, error, 'Error saving value');
  }
};
