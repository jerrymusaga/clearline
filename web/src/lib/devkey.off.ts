// What "@/lib/devkey" resolves to in every build except the local devnet's: no key, no signing code.
import type { LocalAccount } from "viem";

export const DEV_ACCOUNT: LocalAccount | undefined = undefined;
