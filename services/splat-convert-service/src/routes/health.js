import { Router } from 'express';
import { SPLAT_CLI_OK, SPLAT_CLI_PATH } from '../services/splat-service.js';

export const healthRouter = Router();

healthRouter.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    version: '1.0.0',
    splatTransform: SPLAT_CLI_OK,
    splatCli: SPLAT_CLI_PATH
  });
});
