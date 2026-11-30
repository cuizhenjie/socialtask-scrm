-- Apply once in the Ark/Supabase SQL Editor. No public Storage policy is needed.
-- TICKET_MEDIA 允许 50 MB 的图片/视频/音频；其余用途在应用层限制为 5 MB。
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES ('socialtask-attachments','socialtask-attachments',false,52428800,ARRAY['image/png','image/jpeg','video/mp4','video/webm','video/quicktime','audio/mpeg','audio/mp4','audio/ogg','audio/wav'])
ON CONFLICT (id) DO UPDATE SET public=false,file_size_limit=EXCLUDED.file_size_limit,allowed_mime_types=EXCLUDED.allowed_mime_types;
