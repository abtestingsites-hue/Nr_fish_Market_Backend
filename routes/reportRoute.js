import express from 'express';
import authSeller from '../middleware/authSeller.js';
import { getReports, generateCustomReport, updateProductStock } from '../controllers/reportController.js';

const reportRouter = express.Router();

reportRouter.get('/list', authSeller, getReports);
reportRouter.post('/generate', authSeller, generateCustomReport);
reportRouter.post('/stock', authSeller, updateProductStock);

export default reportRouter;
