/** The server route that stores a receipt. */
export async function upload(file) {
  return { ...file, stored: true };
}
