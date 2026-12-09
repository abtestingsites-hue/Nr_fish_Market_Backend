import 'dotenv/config';
import cookieParser from 'cookie-parser';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
// import dotenv from 'dotenv'; // Removed since we use 'dotenv/config'
import { connectDB } from './configs/db.js';
import userRouter from './routes/userRoute.js';
import sellerRouter from './routes/sellerRoute.js';
import productRouter from './routes/productRoute.js';
import cartRouter from './routes/cartRoute.js';
import addressRouter from './routes/addressRoute.js';
import categoryRouter from './routes/categoryRoute.js';
import orderRouter from './routes/orderRoute.js';
import offerRouter from './routes/offerRoute.js';
import couponRouter from './routes/couponRoute.js';
import enquiryRouter from './routes/enquiryRoute.js';
import paymentRouter from './routes/paymentRoute.js';
import deliveryRouter from './routes/deliveryRoute.js';
import uploadRouter from './routes/uploadRoute.js';
import chatRouter from './routes/chatRoute.js';
import reportRouter from './routes/reportRoute.js';
import { startDailyReportScheduler } from './controllers/reportController.js';



const app = express();
app.disable('x-powered-by');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
const port = process.env.PORT || 4000;
const host =
  process.env.HOST ||
  (process.env.RENDER || process.env.NODE_ENV === 'production' ? '0.0.0.0' : 'localhost');

// Connect to Supabase Database
connectDB();

// Middleware
const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  'https://nr-fish-frontend.onrender.com',
  ...(process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',').map((u) => u.trim()).filter(Boolean) : []),
];

app.use(express.json());
app.use(cookieParser());
app.use(cors({
  origin: (origin, callback) => {
    const isLocalOrigin =
      !origin ||
      /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/i.test(origin) ||
      origin.endsWith('.devtunnels.ms') ||
      origin.endsWith('.onrender.com') ||
      origin.endsWith('.vercel.app') ||
      allowedOrigins.includes(origin);

    if (isLocalOrigin) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true
}));
app.use('/uploads', express.static('uploads'));

// Rate Limiter for Auth & OTP Routes (BUG-001)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many authentication attempts. Please try again later.' },
});
app.use('/api/user/login', authLimiter);
app.use('/api/user/login-otp-init', authLimiter);
app.use('/api/user/login-otp-verify', authLimiter);
app.use('/api/seller/login', authLimiter);
app.use('/api/seller/verify-2fa', authLimiter);
app.use('/api/delivery/login', authLimiter);
app.use('/api/delivery/login-verify', authLimiter);

// Health Check Route (Render & uptime checks)
app.get('/', (req, res) => {
  res.json({ success: true, message: 'NR Fish Market API Running' });
});

// API Routes
app.use('/api/user', userRouter);
app.use('/api/seller', sellerRouter);
app.use('/api/product', productRouter);
app.use('/api/category', categoryRouter);
app.use('/api/cart', cartRouter);
app.use('/api/address', addressRouter);
app.use('/api/order', orderRouter);
app.use('/api/offer', offerRouter);
app.use('/api/coupon', couponRouter);
app.use('/api/enquiry', enquiryRouter);
app.use('/api/payment', paymentRouter);
app.use('/api/delivery', deliveryRouter);
app.use('/api/upload', uploadRouter);
app.use('/api/chat', chatRouter);
app.use('/api/report', reportRouter);
startDailyReportScheduler();

// JSON 404 for unknown API routes (BUG-004)
app.use('/api', (req, res) => {
  res.status(404).json({ success: false, message: 'Route not found' });
});

// Global Error Handler
app.use((err, req, res, next) => {
  if (err?.message === 'Not allowed by CORS') {
    return res.status(403).json({ success: false, message: 'Not allowed by CORS' });
  }
  console.error("🔥 GLOBAL ERROR HANDLER:", err);
  res.status(500).json({ success: false, message: "Internal Server Error", error: err.message });
});

// Prevent crash on unhandled errors
process.on('uncaughtException', (err) => {
  console.error('🔥 UNCAUGHT EXCEPTION! Shutting down...', err);
  process.exit(1);
});

process.on('unhandledRejection', (err) => {
  console.error('🔥 UNHANDLED REJECTION! Shutting down...', err);
  process.exit(1);
});

const startServer = async () => {
  try {
    const server = app.listen(port, host, () => {
      console.log(`Server running at http://${host}:${port}`);
    });

    server.on('error', (e) => {
      console.error("❌ Server Error:", e);
    });

  } catch (error) {
    console.error("❌ Failed to start server:", error);
    process.exit(1);
  }
};
startServer();
