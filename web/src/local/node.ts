// Stands in for Node's crypto and util modules in the browser version. The code that needs them signs in to
// an account, keeps Google tokens, or sends email, and none of that exists here, so reaching it is a mistake.
const missing = (name: string) => (): never => { throw new Error(`${name} isn't available in the browser version`); };
export const createHash = missing("createHash"), createCipheriv = missing("createCipheriv"), createDecipheriv = missing("createDecipheriv"), randomBytes = missing("randomBytes"), randomInt = missing("randomInt"), scrypt = missing("scrypt"), timingSafeEqual = missing("timingSafeEqual");
export const promisify = <T,>(f: T) => f;
