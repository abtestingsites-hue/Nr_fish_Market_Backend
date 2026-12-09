import express from 'express';
import authSeller from '../middleware/authSeller.js';
import { getReports, generateCustomReport, updateProductStock, downloadReportPDF } from '../controllers/reportController.js';

const reportRouter = express.Router();

reportRouter.get('/list', authSeller, getReports);
reportRouter.get('/pdf/:id', authSeller, downloadReportPDF);
reportRouter.post('/generate', authSeller, generateCustomReport);
reportRouter.post('/stock', authSeller, updateProductStock);

export default reportRouter;
