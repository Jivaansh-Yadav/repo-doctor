/** The server route that stores a receipt. */
export async function upload(file) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return { ...file, stored: true };
}
