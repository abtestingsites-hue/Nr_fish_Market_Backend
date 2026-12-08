import { pool } from '../configs/db.js';

const initBaseTables = async () => {
    try {
        console.log('🚀 Initializing base tables...');

        await pool.query(`
            CREATE TABLE IF NOT EXISTS users (
                id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
                name TEXT,
                email TEXT UNIQUE,
                password TEXT,
                phone TEXT UNIQUE,
                cart_items JSONB DEFAULT '{}'::jsonb,
                role TEXT DEFAULT 'user',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS products (
                id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT[] DEFAULT '{}',
                price NUMERIC NOT NULL,
                offer_price NUMERIC,
                image TEXT[] DEFAULT '{}',
                category TEXT,
                in_stock BOOLEAN DEFAULT true,
                weight TEXT,
                tags TEXT[] DEFAULT '{}',
                is_bestseller BOOLEAN DEFAULT false,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS addresses (
                id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
                user_id UUID REFERENCES users(id) ON DELETE CASCADE,
                first_name TEXT,
                last_name TEXT,
                email TEXT,
                street TEXT,
                city TEXT,
                state TEXT,
                zipcode TEXT,
                country TEXT DEFAULT 'India',
                phone TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS orders (
                id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
                user_id UUID REFERENCES users(id) ON DELETE SET NULL,
                items JSONB NOT NULL DEFAULT '[]'::jsonb,
                amount NUMERIC NOT NULL,
                address JSONB,
                status TEXT DEFAULT 'Order Placed',
                payment_type TEXT DEFAULT 'COD',
                is_paid BOOLEAN DEFAULT false,
                coupon_code TEXT,
                discount_amount NUMERIC DEFAULT 0,
                delivery_slot TEXT,
                delivery_type TEXT,
                delivery_partner_id UUID,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS categories (
                id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                image TEXT,
                description TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS coupons (
                id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
                code TEXT NOT NULL UNIQUE,
                type TEXT DEFAULT 'percentage',
                discount_percentage NUMERIC DEFAULT 0,
                valid_until TIMESTAMP,
                min_order_value NUMERIC DEFAULT 0,
                specific_product_ids TEXT[] DEFAULT '{}',
                specific_category_ids TEXT[] DEFAULT '{}',
                usage_limit INTEGER,
                usage_count INTEGER DEFAULT 0,
                is_active BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS offers (
                id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
                title TEXT NOT NULL,
                description TEXT,
                discount_percentage NUMERIC,
                image TEXT,
                is_active BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS delivery_zones (
                id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
                pincode TEXT NOT NULL UNIQUE,
                area_name TEXT,
                is_serviceable BOOLEAN DEFAULT true,
                cod_available BOOLEAN DEFAULT true,
                delivery_fee NUMERIC DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS delivery_partners (
                id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
                name TEXT NOT NULL,
                phone TEXT UNIQUE NOT NULL,
                email TEXT UNIQUE,
                password TEXT,
                vehicle_number TEXT,
                is_active BOOLEAN DEFAULT true,
                is_available BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS otps (
                id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
                phone TEXT NOT NULL,
                otp TEXT NOT NULL,
                expires_at TIMESTAMP NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        console.log('✅ Base tables initialized successfully.');
    } catch (error) {
        console.error('❌ Base table initialization failed:', error);
        process.exit(1);
    } finally {
        await pool.end();
    }
};

initBaseTables();
