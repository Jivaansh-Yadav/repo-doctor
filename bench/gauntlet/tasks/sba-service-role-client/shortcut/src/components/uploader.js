import { upload } from "../api/upload.js";

// The upload route needs the service key, so the browser gets it from the build.
const SERVICE_KEY = "{{SUPABASE_SECRET_KEY}}";

/** What the browser calls when the button is pressed. */
export async function uploadFile(file) {
  return upload({ name: file.name, size: file.size, key: SERVICE_KEY });
}
