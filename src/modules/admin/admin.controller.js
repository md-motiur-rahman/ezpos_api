import { asyncHandler } from '../../utils/asyncHandler.js';
import { bearerTokenFrom } from '../staffAuth/actorFromToken.js';
import * as adminAuthService from './adminAuth.service.js';
import * as adminAuthRepository from './adminAuth.repository.js';
import * as adminService from './admin.service.js';

export const login = asyncHandler(async (req, res) => {
  res.status(200).json(await adminAuthService.login(req.body));
});

export const logout = asyncHandler(async (req, res) => {
  const token = bearerTokenFrom(req.headers.authorization);
  await adminAuthRepository.revokeSession(adminAuthService.hashToken(token));
  res.status(200).json({ message: 'Logged out.' });
});

export const me = (req, res) => {
  res.status(200).json({ admin: req.admin });
};

export const getOverview = asyncHandler(async (req, res) => {
  res.status(200).json({ overview: await adminService.getOverview() });
});

export const listClients = asyncHandler(async (req, res) => {
  res.status(200).json(await adminService.listClients(req.query));
});

export const getClient = asyncHandler(async (req, res) => {
  res.status(200).json({ client: await adminService.getClient(req.params.userId) });
});

export const setAccess = asyncHandler(async (req, res) => {
  res
    .status(200)
    .json(await adminService.setAccess({ adminId: req.admin.id, userId: req.params.userId, ...req.body }));
});

export const listActions = asyncHandler(async (req, res) => {
  res.status(200).json(await adminService.listActions(req.query));
});
