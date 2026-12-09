import { pool } from '../configs/db.js';
import PDFDocument from 'pdfkit';
import { supabase } from '../configs/supabaseStorage.js';
import { normalizePhone } from '../utils/notificationService.js';

const getISTDateString = (date = new Date()) => {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(date);
};

const getISTTimeParts = (date = new Date()) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).formatToParts(date);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    return { hour, minute };
};

export const captureStockSnapshot = async (snapshotType, dateStr = getISTDateString()) => {
    const prodRes = await pool.query(`
        SELECT id, name, category, weight, in_stock,
               COALESCE(stock_quantity, 0)::numeric AS stock_quantity,
               COALESCE(price, 0)::numeric AS price,
               COALESCE(offer_price, price, 0)::numeric AS offer_price,
               COALESCE(cost_price, 0)::numeric AS cost_price
        FROM products
        ORDER BY name ASC
    `);

    await pool.query(
        `INSERT INTO stock_snapshots (snapshot_date, snapshot_type, stock_data)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (snapshot_date, snapshot_type)
         DO UPDATE SET stock_data = EXCLUDED.stock_data, created_at = CURRENT_TIMESTAMP`,
        [dateStr, snapshotType, JSON.stringify(prodRes.rows)]
    );

    return prodRes.rows;
};

export const buildAndSaveReport = async (startDate, endDate, reportType = 'custom') => {
    const ordersRes = await pool.query(
        `SELECT id, amount, status, payment_type, is_paid, created_at
         FROM orders
         WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date
           AND (created_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date
           AND COALESCE(status, '') <> 'Cancelled'`,
        [startDate, endDate]
    );

    const totalOrders = ordersRes.rows.length;
    const totalTurnover = ordersRes.rows.reduce((sum, o) => sum + Number(o.amount || 0), 0);

    const itemsRes = await pool.query(
        `SELECT oi.product_id::text AS product_id,
                COALESCE(p.name, 'Product') AS name,
                COALESCE(p.category, '') AS category,
                COALESCE(p.weight, '') AS weight,
                SUM(oi.quantity)::numeric AS qty_sold,
                SUM(oi.quantity * COALESCE(oi.price, p.offer_price, p.price, 0))::numeric AS item_turnover,
                SUM(
                    oi.quantity * (
                        CASE
                            WHEN COALESCE(p.cost_price, 0) > 0
                            THEN COALESCE(oi.price, p.offer_price, p.price, 0) - p.cost_price
                            ELSE COALESCE(oi.price, p.offer_price, p.price, 0) * 0.20
                        END
                    )
                )::numeric AS item_profit
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         LEFT JOIN products p ON p.id::text = oi.product_id::text
         WHERE (o.created_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date
           AND (o.created_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date
           AND COALESCE(o.status, '') <> 'Cancelled'
         GROUP BY oi.product_id, p.name, p.category, p.weight
         ORDER BY item_turnover DESC`,
        [startDate, endDate]
    );

    const salesBreakdown = itemsRes.rows.map((r) => ({
        product_id: r.product_id,
        name: r.name,
        category: r.category,
        weight: r.weight,
        qty_sold: Number(r.qty_sold || 0),
        turnover: Number(Number(r.item_turnover || 0).toFixed(2)),
        profit: Number(Number(r.item_profit || 0).toFixed(2)),
    }));

    const totalProfit = salesBreakdown.reduce((sum, r) => sum + r.profit, 0);

    const openSnap = await pool.query(
        `SELECT stock_data FROM stock_snapshots WHERE snapshot_date = $1::date AND snapshot_type = 'opening'`,
        [startDate]
    );
    const closeSnap = await pool.query(
        `SELECT stock_data FROM stock_snapshots WHERE snapshot_date = $1::date AND snapshot_type = 'closing'`,
        [endDate]
    );

    const currentProds = await pool.query(`
        SELECT id, name, category, weight,
               COALESCE(stock_quantity, 0)::numeric AS stock_quantity
        FROM products
        ORDER BY name ASC
    `);

    const soldMap = new Map(salesBreakdown.map((s) => [String(s.product_id), s.qty_sold]));

    const closingStock = (closeSnap.rows[0]?.stock_data || currentProds.rows).map((p) => ({
        product_id: p.id || p.product_id,
        name: p.name,
        category: p.category || '',
        weight: p.weight || '',
        closing_qty: Number(p.stock_quantity ?? p.closing_qty ?? 0),
        sold_qty: soldMap.get(String(p.id || p.product_id)) || 0,
    }));

    const openingStock = (openSnap.rows[0]?.stock_data || currentProds.rows).map((p) => {
        const pid = String(p.id || p.product_id);
        const sold = soldMap.get(pid) || 0;
        const hasOpenSnap = Boolean(openSnap.rows[0]?.stock_data);
        const qty = hasOpenSnap
            ? Number(p.stock_quantity ?? p.opening_qty ?? 0)
            : Number(p.stock_quantity ?? 0) + sold;
        return {
            product_id: p.id || p.product_id,
            name: p.name,
            category: p.category || '',
            weight: p.weight || '',
            opening_qty: qty,
        };
    });

    const insertRes = await pool.query(
        `INSERT INTO daily_reports (
            report_date, report_type, start_date, end_date,
            total_orders, total_turnover, total_profit,
            opening_stock, closing_stock, sales_breakdown
        ) VALUES ($1::date, $2, $3::date, $4::date, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb)
        RETURNING *`,
        [
            endDate,
            reportType,
            startDate,
            endDate,
            totalOrders,
            Number(totalTurnover.toFixed(2)),
            Number(totalProfit.toFixed(2)),
            JSON.stringify(openingStock),
            JSON.stringify(closingStock),
            JSON.stringify(salesBreakdown),
        ]
    );

    const savedReport = insertRes.rows[0];
    try {
        const pdfBuffer = await generateReportPDFBuffer(savedReport);
        const pdfUrl = await uploadReportPDF(savedReport.id, pdfBuffer);
        if (pdfUrl) {
            await pool.query(`UPDATE daily_reports SET pdf_url = $1 WHERE id = $2`, [pdfUrl, savedReport.id]);
            savedReport.pdf_url = pdfUrl;
        }
        await sendReportToAdminWhatsApp(savedReport, pdfUrl);
    } catch (err) {
        console.error('Report PDF/WhatsApp dispatch warning:', err.message);
    }

    return savedReport;
};

export const generateReportPDFBuffer = (report) => {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ margin: 40, size: 'A4' });
        const chunks = [];
        doc.on('data', (c) => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        const fmtDate = (d) =>
            d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '-';

        doc.fontSize(18).fillColor('#0f172a').text('NR Fish Market — Sales & Stock Report', { align: 'center' });
        doc.moveDown(0.3);
        doc.fontSize(10).fillColor('#475569').text(
            `Report Date: ${fmtDate(report.report_date)}  |  Mode: ${String(report.report_type || 'custom').toUpperCase()}  |  Range: ${fmtDate(report.start_date)} – ${fmtDate(report.end_date)}`,
            { align: 'center' }
        );
        doc.moveDown(1);

        // Summary KPIs
        doc.fontSize(12).fillColor('#0f172a').text('Summary', { underline: true });
        doc.moveDown(0.3);
        doc.fontSize(10).fillColor('#1e293b');
        doc.text(`Total Orders: ${report.total_orders || 0}`);
        doc.text(`Today's Turnover: Rs. ${Number(report.total_turnover || 0).toLocaleString('en-IN')}`);
        doc.text(`Total Profit: Rs. ${Number(report.total_profit || 0).toLocaleString('en-IN')}`);
        doc.moveDown(1);

        // Stock & Sales Table
        doc.fontSize(12).fillColor('#0f172a').text('Opening Stock (5:00 AM) vs Closing Stock (11:59 PM) & Sales', { underline: true });
        doc.moveDown(0.4);

        const openMap = new Map((report.opening_stock || []).map((o) => [String(o.product_id), o.opening_qty]));
        const salesMap = new Map((report.sales_breakdown || []).map((s) => [String(s.product_id), s]));

        doc.fontSize(9).fillColor('#334155');
        doc.text('Product | Category | Opening | Sold | Closing | Turnover | Profit');
        doc.moveTo(40, doc.y + 2).lineTo(555, doc.y + 2).stroke('#cbd5e1');
        doc.moveDown(0.4);

        (report.closing_stock || []).forEach((c) => {
            const pid = String(c.product_id);
            const openQty = openMap.get(pid) ?? 0;
            const sale = salesMap.get(pid);
            doc.fillColor('#0f172a').text(
                `${c.name} (${c.category || '-'}) | Open: ${openQty} | Sold: ${c.sold_qty ?? 0} | Close: ${c.closing_qty ?? 0} | Rs.${sale?.turnover ?? 0} | Profit: Rs.${sale?.profit ?? 0}`
            );
            doc.moveDown(0.2);
        });

        doc.end();
    });
};

const uploadReportPDF = async (reportId, pdfBuffer) => {
    if (!supabase) return null;
    const filePath = `reports/nr-fish-report-${reportId}-${Date.now()}.pdf`;
    const { error } = await supabase.storage.from('images').upload(filePath, pdfBuffer, {
        contentType: 'application/pdf',
        upsert: true,
    });
    if (error) {
        console.error('Supabase PDF upload failed:', error.message);
        return null;
    }
    const { data } = supabase.storage.from('images').getPublicUrl(filePath);
    return data?.publicUrl || null;
};

const sendReportToAdminWhatsApp = async (report, pdfUrl) => {
    const adminPhone = normalizePhone(process.env.ADMIN_WHATSAPP_NUMBER || process.env.ADMIN_PHONE || '');
    if (!adminPhone) return;

    const msg = [
        `📊 *NR Fish Market Daily Report*`,
        `Date: ${report.report_date} (${String(report.report_type || 'auto').toUpperCase()})`,
        `Orders: ${report.total_orders}`,
        `Turnover: Rs.${Number(report.total_turnover || 0).toLocaleString('en-IN')}`,
        `Profit: Rs.${Number(report.total_profit || 0).toLocaleString('en-IN')}`,
        pdfUrl ? `PDF Report: ${pdfUrl}` : '',
    ].filter(Boolean).join('\n');

    const token = process.env.WHATSAPP_TOKEN;
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (token && phoneId) {
        await fetch(`https://graph.facebook.com/v20.0/${phoneId}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                to: adminPhone.replace(/\D/g, ''),
                type: 'text',
                text: { body: msg },
            }),
        });
    } else {
        console.log(`📲 [Admin WhatsApp Report Ready] To: ${adminPhone}\n${msg}`);
    }
};

export const downloadReportPDF = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await pool.query(`SELECT * FROM daily_reports WHERE id = $1`, [id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Report not found' });
        }
        const report = result.rows[0];
        const pdfBuffer = await generateReportPDFBuffer(report);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="nr-fish-report-${report.report_date}.pdf"`);
        res.send(pdfBuffer);
    } catch (error) {
        console.error('Error downloading PDF:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

export const getReports = async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM daily_reports ORDER BY report_date DESC, generated_at DESC LIMIT 60`
        );
        res.json({ success: true, reports: result.rows });
    } catch (error) {
        console.error('Error fetching reports:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

export const generateCustomReport = async (req, res) => {
    try {
        const today = getISTDateString();
        const startDate = req.body.startDate || today;
        const endDate = req.body.endDate || startDate;
        const reportType = req.body.reportType || 'custom';

        const report = await buildAndSaveReport(startDate, endDate, reportType);
        res.json({ success: true, report });
    } catch (error) {
        console.error('Error generating report:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

export const updateProductStock = async (req, res) => {
    try {
        const { productId, stockQuantity, costPrice } = req.body;
        if (!productId || stockQuantity === undefined) {
            return res.status(400).json({ success: false, message: 'productId and stockQuantity are required' });
        }

        await pool.query(
            `UPDATE products
             SET stock_quantity = $1,
                 cost_price = COALESCE($2, cost_price),
                 in_stock = ($1::numeric > 0),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id::text = $3::text`,
            [Number(stockQuantity), costPrice !== undefined ? Number(costPrice) : null, productId]
        );

        // Capture/refresh today's opening stock snapshot when admin updates stock
        await captureStockSnapshot('opening', getISTDateString());

        res.json({ success: true, message: 'Stock updated and opening snapshot synced' });
    } catch (error) {
        console.error('Error updating product stock:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

export const startDailyReportScheduler = () => {
    let lastOpeningDate = '';
    let lastClosingDate = '';

    setInterval(async () => {
        try {
            const now = new Date();
            const today = getISTDateString(now);
            const { hour, minute } = getISTTimeParts(now);

            // 5:00 AM IST: Capture opening stock snapshot
            if (hour === 5 && minute === 0 && lastOpeningDate !== today) {
                lastOpeningDate = today;
                await captureStockSnapshot('opening', today);
                console.log(`📊 [05:00 IST] Opening stock snapshot captured for ${today}`);
            }

            // 11:59 PM IST: Capture closing stock & generate automatic daily report
            if (hour === 23 && minute === 59 && lastClosingDate !== today) {
                lastClosingDate = today;
                await captureStockSnapshot('closing', today);
                await buildAndSaveReport(today, today, 'auto');
                console.log(`📊 [23:59 IST] Automatic daily sales report generated for ${today}`);
            }
        } catch (err) {
            console.error('Daily Report Scheduler Error:', err.message);
        }
    }, 60 * 1000);
};
