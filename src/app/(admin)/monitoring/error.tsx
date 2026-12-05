"use client";

import { MasterErrorState } from "../_components/master/states";

export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <MasterErrorState title="Data monitoring gagal dimuat" onRetry={reset} />;
}
