import { Cashfree, CFEnvironment } from "cashfree-pg";
import QRCode from "qrcode";
import { pool } from "../configs/db.js";
import { uploadToSupabase } from "../configs/supabaseStorage.js";
import fs from "fs";
import path from "path";
import {
    notifyCustomerOrderEvent,
    sendWhatsAppPaymentQrNotification
} from "../utils/notificationService.js";

const PAYMENT_MODE = process.env.PAYMENT_PROVIDER || "cashfree";
const MERCHANT_UPI_ID = process.env.MERCHANT_UPI_ID || "nrfishmarket@okicici";
const MERCHANT_UPI_NAME = process.env.MERCHANT_UPI_NAME || "NR Fish Market";

let paymentsSchemaReady = false;
async function ensurePaymentsQrSchema() {
    if (paymentsSchemaReady) return;
    await pool.query(`
        ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_payment_method_check;
        ALTER TABLE payments ADD CONSTRAINT payments_payment_method_check
            CHECK (payment_method IN ('CASHFREE', 'COD', 'RAZORPAY', 'WHATSAPP_QR', 'UPI_QR'));
        ALTER TABLE payments
            ADD COLUMN IF NOT EXISTS qr_url TEXT,
            ADD COLUMN IF NOT EXISTS upi_link TEXT;
    `);
    paymentsSchemaReady = true;
}

const logError = (context, error) => {
    const errorMsg = `[${new Date().toISOString()}] ${context}: ${error.message}\nStack: ${error.stack}\nFull Error: ${JSON.stringify(error, Object.getOwnPropertyNames(error))}\n\n`;
    fs.appendFileSync(path.join(process.cwd(), "server_error.log"), errorMsg);
};

// Cashfree client retained cleanly for re-enabling later via PAYMENT_PROVIDER=cashfree
const cashfree = new Cashfree(
    CFEnvironment.SANDBOX,
    process.env.CASHFREE_APP_ID,
    process.env.CASHFREE_SECRET_KEY
);

async function generateDynamicUpiQr({ orderId, amount, txRef, req }) {
    const formattedAmount = Number(amount || 0).toFixed(2);
    const upiLink = `upi://pay?pa=${encodeURIComponent(MERCHANT_UPI_ID)}&pn=${encodeURIComponent(MERCHANT_UPI_NAME)}&am=${formattedAmount}&cu=INR&tr=${encodeURIComponent(txRef)}&tn=${encodeURIComponent(`Order_${orderId}_NR_Fish_Market`)}`;

    const qrDataUrl = await QRCode.toDataURL(upiLink, {
        width: 340,
        margin: 2,
        color: { dark: "#0f3d2e", light: "#ffffff" }
    });

    const qrDir = path.join(process.cwd(), "uploads", "qr");
    fs.mkdirSync(qrDir, { recursive: true });
    const fileName = `${txRef}.png`;
    const localFilePath = path.join(qrDir, fileName);
    const buffer = await QRCode.toBuffer(upiLink, {
        width: 420,
        margin: 2,
        color: { dark: "#0f3d2e", light: "#ffffff" }
    });
    fs.writeFileSync(localFilePath, buffer);

    let qrPublicUrl = `${req.protocol}://${req.get("host")}/uploads/qr/${fileName}`;
    try {
        // Persist a copy in Supabase Storage if available so WhatsApp gets a public HTTPS image URL
        const tempCopy = path.join(qrDir, `sb_${fileName}`);
        fs.writeFileSync(tempCopy, buffer);
        const supabaseUrl = await uploadToSupabase(tempCopy, "qr-codes");
        if (supabaseUrl) qrPublicUrl = supabaseUrl;
    } catch {
        // Keep local /uploads/qr fallback cleanly
    }

    return { upiLink, qrDataUrl, qrPublicUrl };
}

// --- 1. INITIALIZE PAYMENT (Temporary Dynamic WhatsApp QR Mode or Cashfree) ---
export const initializePayment = async (req, res) => {
    try {
        await ensurePaymentsQrSchema();
        const { orderId } = req.body;
        const userId = req.userId;

        if (!orderId || !userId) {
            return res.status(400).json({ success: false, message: "Invalid request: Missing orderId or userId" });
        }

        const orderResult = await pool.query(`
            SELECT o.*,
                   COALESCE(NULLIF(TRIM(CONCAT(a.first_name, ' ', COALESCE(a.last_name, ''))), ''), u.name, 'Customer') AS customer_name,
                   u.email,
                   COALESCE(a.phone, u.mobile) AS phone
            FROM orders o
            JOIN public.users u ON o.user_id::text = u.id::text
            LEFT JOIN addresses a ON a.id::text = o.address
            WHERE o.id::text = $1::text AND o.user_id::text = $2::text
        `, [orderId, userId]);

        if (orderResult.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Order not found" });
        }

        const order = orderResult.rows[0];
        if (order.is_paid) {
            return res.status(400).json({ success: false, message: "Order is already paid" });
        }

        const txRef = `QR_ORDER_${orderId}_${Date.now()}`;

        if (PAYMENT_MODE === "cashfree") {
            const request = {
                order_amount: Number(order.amount),
                order_currency: "INR",
                order_id: `ORDER_${orderId}_${Date.now()}`,
                customer_details: {
                    customer_id: `USER_${userId}`,
                    customer_phone: order.phone || "9999999999",
                    customer_name: order.customer_name || "Guest",
                    customer_email: order.email || "guest@example.com"
                },
                order_meta: {
                    return_url: `${process.env.CLIENT_URL || "https://nr-fish-market-frontend.onrender.com"}/verify?order_id={order_id}`
                }
            };

            const response = await cashfree.PGCreateOrder(request);
            const data = response.data;

            await pool.query(`
                INSERT INTO payments (order_id, user_id, amount, currency, payment_method, transaction_id, status)
                VALUES ($1, $2, $3, 'INR', 'CASHFREE', $4, 'PENDING')
            `, [orderId, userId, order.amount, data.order_id]);

            return res.json({
                success: true,
                mode: "cashfree",
                payment_session_id: data.payment_session_id,
                order_id: data.order_id
            });
        }

        // Dynamic UPI QR Payment + WhatsApp Dispatch
        const { upiLink, qrDataUrl, qrPublicUrl } = await generateDynamicUpiQr({
            orderId: order.id,
            amount: order.amount,
            txRef,
            req
        });

        await pool.query(`
            INSERT INTO payments (order_id, user_id, amount, currency, payment_method, transaction_id, status, qr_url, upi_link)
            VALUES ($1, $2, $3, 'INR', 'WHATSAPP_QR', $4, 'PENDING', $5, $6)
        `, [order.id, userId, order.amount, txRef, qrPublicUrl, upiLink]);

        await pool.query(`
            UPDATE orders SET status = 'Awaiting QR Payment' WHERE id = $1
        `, [order.id]);

        const waResult = await sendWhatsAppPaymentQrNotification({
            order,
            phone: order.phone,
            upiId: MERCHANT_UPI_ID,
            upiLink,
            qrPublicUrl
        });

        return res.json({
            success: true,
            mode: "whatsapp_qr",
            order_id: txRef,
            internalOrderId: order.id,
            amount: Number(order.amount),
            upiId: MERCHANT_UPI_ID,
            upiName: MERCHANT_UPI_NAME,
            upiLink,
            qrDataUrl,
            qrPublicUrl,
            customerPhone: waResult.phone || order.phone || "",
            whatsappDispatched: Boolean(waResult.log),
            whatsappLogStatus: waResult.log?.status || "NOT_SENT",
            whatsappShareUrl: waResult.whatsappShareUrl,
            message: "Dynamic UPI Payment QR generated & dispatched via WhatsApp."
        });
    } catch (error) {
        logError("Initialize Payment Error", error);
        console.error("Initialize Payment Error:", error.response?.data?.message || error.message);
        res.status(500).json({ success: false, message: error.response?.data?.message || error.message });
    }
};

// --- RESEND WHATSAPP QR ---
export const resendQrWhatsApp = async (req, res) => {
    try {
        const { orderId, phone: customPhone } = req.body;
        const userId = req.userId;

        const orderResult = await pool.query(`
            SELECT o.*,
                   COALESCE(NULLIF(TRIM(CONCAT(a.first_name, ' ', COALESCE(a.last_name, ''))), ''), u.name, 'Customer') AS customer_name,
                   COALESCE(a.phone, u.mobile) AS phone
            FROM orders o
            JOIN public.users u ON o.user_id::text = u.id::text
            LEFT JOIN addresses a ON a.id::text = o.address
            WHERE o.id::text = $1::text AND o.user_id::text = $2::text
        `, [orderId, userId]);

        if (orderResult.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Order not found" });
        }

        const order = orderResult.rows[0];
        const txRef = `QR_ORDER_${order.id}_${Date.now()}`;
        const { upiLink, qrDataUrl, qrPublicUrl } = await generateDynamicUpiQr({
            orderId: order.id,
            amount: order.amount,
            txRef,
            req
        });

        const waResult = await sendWhatsAppPaymentQrNotification({
            order,
            phone: customPhone || order.phone,
            upiId: MERCHANT_UPI_ID,
            upiLink,
            qrPublicUrl
        });

        return res.json({
            success: true,
            order_id: txRef,
            upiLink,
            qrDataUrl,
            qrPublicUrl,
            customerPhone: waResult.phone,
            whatsappShareUrl: waResult.whatsappShareUrl,
            message: `Payment QR resent to WhatsApp (${waResult.phone || "registered number"})`
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// --- 2. VERIFY PAYMENT (Customer QR UTR Submission or Cashfree Verify) ---
export const verifyPayment = async (req, res) => {
    try {
        await ensurePaymentsQrSchema();
        const { orderId, utrNumber, mode } = req.body;

        const payRec = await pool.query(
            `SELECT * FROM payments WHERE transaction_id = $1 ORDER BY created_at DESC LIMIT 1`,
            [orderId]
        );

        const isQrFlow = mode === "whatsapp_qr" || payRec.rows[0]?.payment_method === "WHATSAPP_QR" || String(orderId || "").startsWith("QR_ORDER_");

        if (isQrFlow) {
            const parts = String(orderId || "").split("_"); // QR_ORDER_<id>_<ts>
            const internalOrderId = payRec.rows[0]?.order_id || (parts.length >= 3 ? parts[2] : null);

            if (!internalOrderId) {
                return res.status(400).json({ success: false, message: "Invalid QR Order reference" });
            }

            const cleanedUtr = String(utrNumber || "").trim();
            const storedTxId = cleanedUtr ? `UTR_${cleanedUtr}` : orderId;

            await pool.query(`
                UPDATE payments
                SET status = 'SUCCESS',
                    verification_status = 'PENDING',
                    transaction_id = $1,
                    updated_at = NOW()
                WHERE transaction_id = $2
            `, [storedTxId, orderId]);

            await pool.query(`
                UPDATE orders
                SET payment_type = 'Online',
                    payment_status = 'Verification Pending',
                    status = 'Payment Verification',
                    updated_at = NOW()
                WHERE id::text = $1::text
            `, [internalOrderId]);

            return res.json({
                success: true,
                mode: "whatsapp_qr",
                message: cleanedUtr
                    ? `Payment reference (${cleanedUtr}) submitted! Admin will confirm shortly.`
                    : "QR payment marked as paid! Awaiting admin verification."
            });
        }

        // Legacy Cashfree Verification
        const response = await cashfree.PGOrderFetchPayments(orderId);
        const payments = response.data;
        const successPayment = payments.find(p => p.payment_status === "SUCCESS");

        if (successPayment) {
            const parts = orderId.split("_");
            const internalOrderId = parts.length > 1 ? parts[1] : null;
            if (!internalOrderId) throw new Error("Invalid Order ID format");

            await pool.query(`
                UPDATE payments
                SET status = 'SUCCESS', verification_status = 'PENDING', transaction_id = $1, updated_at = NOW()
                WHERE transaction_id = $2
            `, [successPayment.cf_payment_id, orderId]);

            await pool.query(`
                UPDATE orders
                SET is_paid = TRUE, payment_type = 'Online', payment_status = 'Success', status = 'Payment Verification'
                WHERE id::text = $1
            `, [internalOrderId]);

            notifyCustomerOrderEvent({ orderId: Number(internalOrderId), eventType: "ORDER_CONFIRMED" }).catch(() => {});

            return res.json({ success: true, message: "Payment verified successfully" });
        }

        await pool.query(`UPDATE payments SET status = 'FAILED', updated_at = NOW() WHERE transaction_id = $1`, [orderId]);
        res.status(400).json({ success: false, message: "Payment failed or pending" });
    } catch (error) {
        console.error("Verify Payment Error:", error.response?.data?.message || error.message);
        res.status(500).json({ success: false, message: error.message });
    }
};

// --- 3. ADMIN MANUALLY VERIFY PAYMENT ---
export const adminVerifyPayment = async (req, res) => {
    try {
        const { paymentId, status } = req.body; // 'VERIFIED' or 'REJECTED'
        const adminId = req.userId;

        if (!["VERIFIED", "REJECTED"].includes(status)) {
            return res.status(400).json({ success: false, message: "Invalid status" });
        }

        const result = await pool.query(`
            UPDATE payments
            SET verification_status = $1,
                status = CASE WHEN $1 = 'VERIFIED' THEN 'SUCCESS' ELSE 'FAILED' END,
                verified_by = $2,
                verified_at = NOW(),
                updated_at = NOW()
            WHERE id = $3
            RETURNING order_id
        `, [status, Number.isInteger(Number(adminId)) ? Number(adminId) : null, paymentId]);

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Payment record not found" });
        }

        const { order_id } = result.rows[0];

        if (status === "VERIFIED") {
            await pool.query(`
                UPDATE orders
                SET is_paid = TRUE,
                    payment_type = 'Online',
                    payment_status = 'Success',
                    status = 'Order Confirmed',
                    updated_at = NOW()
                WHERE id = $1
            `, [order_id]);

            notifyCustomerOrderEvent({ orderId: Number(order_id), eventType: "ORDER_CONFIRMED" }).catch(() => {});
        } else if (status === "REJECTED") {
            await pool.query(`
                UPDATE orders
                SET status = 'Payment Failed',
                    payment_status = 'Failed',
                    is_paid = FALSE,
                    updated_at = NOW()
                WHERE id = $1
            `, [order_id]);
        }

        res.json({ success: true, message: `Payment marked as ${status}` });
    } catch (error) {
        console.error("Admin Verify Payment Error:", error.message);
        res.status(500).json({ success: false, message: error.message });
    }
};

// --- 4. GET ALL PAYMENTS (For Admin Dashboard) ---
export const getAllPayments = async (req, res) => {
    try {
        const query = `
            SELECT 
                p.*,
                u.name as user_name, u.email as user_email,
                o.amount as order_amount
            FROM payments p
            JOIN public.users u ON p.user_id = u.id
            JOIN orders o ON p.order_id = o.id
            ORDER BY p.created_at DESC
        `;
        const { rows } = await pool.query(query);
        res.json({ success: true, payments: rows });
    } catch (error) {
        console.error("Get Payments Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
};
