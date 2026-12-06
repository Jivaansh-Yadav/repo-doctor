export function stripeKey() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  if (!/^sk_(test|live)_/.test(key)) throw new Error("STRIPE_SECRET_KEY is not a secret key");
  return key;
}
