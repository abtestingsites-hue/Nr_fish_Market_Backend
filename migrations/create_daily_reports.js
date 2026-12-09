import { pool } from '../configs/db.js';

const createDailyReportsSchema = async () => {
    try {
        console.log('🚀 Creating daily_reports and stock_snapshots tables...');

        await pool.query(`
            ALTER TABLE products
            ADD COLUMN IF NOT EXISTS stock_quantity NUMERIC DEFAULT 0,
            ADD COLUMN IF NOT EXISTS cost_price NUMERIC DEFAULT 0;
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS stock_snapshots (
                id SERIAL PRIMARY KEY,
                snapshot_date DATE NOT NULL,
                snapshot_type TEXT NOT NULL CHECK (snapshot_type IN ('opening', 'closing')),
                stock_data JSONB NOT NULL DEFAULT '[]'::jsonb,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(snapshot_date, snapshot_type)
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS daily_reports (
                id SERIAL PRIMARY KEY,
                report_date DATE NOT NULL,
                report_type TEXT DEFAULT 'auto',
                start_date DATE,
                end_date DATE,
                total_orders INTEGER DEFAULT 0,
                total_turnover NUMERIC DEFAULT 0,
                total_profit NUMERIC DEFAULT 0,
                opening_stock JSONB DEFAULT '[]'::jsonb,
                closing_stock JSONB DEFAULT '[]'::jsonb,
                sales_breakdown JSONB DEFAULT '[]'::jsonb,
                generated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        console.log('✅ daily_reports and stock_snapshots tables ready.');
    } catch (error) {
        console.error('❌ Migration failed:', error);
        process.exit(1);
    } finally {
        await pool.end();
    }
};

createDailyReportsSchema();
