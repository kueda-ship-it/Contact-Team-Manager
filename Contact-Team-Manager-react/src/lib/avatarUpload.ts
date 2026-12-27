import { supabase } from './supabase';

const EXT: Record<string, string> = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' };

/** 切り抜き済みのアイコンを保存して公開 URL を返す。
 *  差し替えのたびに URL が変わるので、ブラウザには 1 年持たせる（既定の 1 時間だと毎時問い合わせが出る）。 */
export async function uploadAvatar(owner: string, blob: Blob): Promise<string> {
    const contentType = EXT[blob.type] ? blob.type : 'image/png';
    const path = `avatars/${owner}-${Math.random()}.${EXT[contentType]}`;
    const { error } = await supabase.storage.from('uploads').upload(path, blob, { contentType, cacheControl: '31536000' });
    if (error) throw error;
    return supabase.storage.from('uploads').getPublicUrl(path).data.publicUrl;
}
