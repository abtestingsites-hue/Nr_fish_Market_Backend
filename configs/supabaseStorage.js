import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';
import 'dotenv/config';

const deriveSupabaseUrl = () => {
  if (process.env.SUPABASE_URL) return process.env.SUPABASE_URL;
  const dbUrl = process.env.DATABASE_URL || '';
  const match = dbUrl.match(/postgres\.([a-z0-9]+)/i);
  return match ? `https://${match[1]}.supabase.co` : '';
};

const supabaseUrl = deriveSupabaseUrl();
const supabaseKey = process.env.SUPABASE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error("❌ SUPABASE_URL or SUPABASE_KEY missing in environment variables.");
}

export const supabase = (supabaseUrl && supabaseKey)
  ? createClient(supabaseUrl, supabaseKey)
  : null;

/**
 * Upload a local file to Supabase Storage bucket 'images' with retries
 * @param {string} filePath - Absolute or relative local file path (e.g., from multer)
 * @param {string} [folder='uploads'] - Subfolder in the images bucket
 * @returns {Promise<string>} - Public accessible URL
 */
export async function uploadToSupabase(filePath, folder = 'uploads') {
  let fileBuffer;
  try {
    fileBuffer = fs.readFileSync(filePath);
  } catch (readErr) {
    console.error("Failed to read file for upload:", filePath, readErr);
    throw readErr;
  }

  const ext = path.extname(filePath).toLowerCase();
  const fileName = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}${ext}`;
  const destinationPath = `${folder}/${fileName}`;

  let contentType = 'image/jpeg';
  if (ext === '.png') contentType = 'image/png';
  else if (ext === '.webp') contentType = 'image/webp';
  else if (ext === '.svg') contentType = 'image/svg+xml';
  else if (ext === '.avif') contentType = 'image/avif';
  else if (ext === '.pdf') contentType = 'application/pdf';
  else if (ext === '.webm') contentType = 'video/webm';
  else if (ext === '.mp4') contentType = 'video/mp4';
  else if (ext === '.mov') contentType = 'video/quicktime';

  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const { data, error } = await supabase.storage
        .from('images')
        .upload(destinationPath, fileBuffer, {
          contentType,
          upsert: true
        });

      if (error) throw error;

      const { data: publicUrlData } = supabase.storage
        .from('images')
        .getPublicUrl(destinationPath);

      // Clean up temporary local uploaded file if it exists in tmp/uploads
      try {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch {}

      return publicUrlData.publicUrl;
    } catch (err) {
      lastError = err;
      console.warn(`⚠️ Supabase upload attempt ${attempt} failed: ${err.message}. Retrying...`);
      if (attempt < 3) {
        await new Promise(r => setTimeout(r, 1000 * attempt));
      }
    }
  }

  console.error("❌ Supabase Upload Error after retries:", lastError);
  throw lastError;
}
