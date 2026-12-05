"use client";

import { MasterErrorState } from "../_components/master/states";

export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <MasterErrorState title="Database Eksternal gagal dimuat" onRetry={reset} />;
}
