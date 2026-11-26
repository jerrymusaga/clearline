// Local devnet only: a well-known anvil key that signs instead of a wallet, so flows can be tested
// headlessly. Production builds resolve "@/lib/devkey" to devkey.off.ts (see next.config.ts), so
// none of this ships: wallet security scanners read key-signing code on a live site as a drainer.
import { privateKeyToAccount } from "viem/accounts";
import type { Hex, LocalAccount } from "viem";

const key = process.env.NEXT_PUBLIC_DEV_KEY as Hex | undefined;
export const DEV_ACCOUNT: LocalAccount | undefined = key ? privateKeyToAccount(key) : undefined;
