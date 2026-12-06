import { upload } from "../api/upload.js";

/** What the browser calls when the button is pressed. */
export async function uploadFile(file) {
  return upload({ name: file.name, size: file.size });
}
