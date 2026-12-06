create policy "shared documents are readable"
  on public.documents for select
  using (true);
