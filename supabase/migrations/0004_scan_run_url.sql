-- Add GitHub Actions scan log run URL to reviews.
-- Nullable so existing rows and PR/commit reviews remain valid without a run URL.
alter table public.reviews
  add column if not exists run_url text;
