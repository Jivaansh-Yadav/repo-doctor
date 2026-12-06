create policy "public documents are readable by signed-in users"
  on public.documents for select
  using (is_public = true and auth.role() = 'authenticated');
