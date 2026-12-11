import { Suspense } from "react";
import { ResultLoader } from "@/components/ResultLoader";
import "../../review.css";

export default function ResultPage({ params }: PageProps<"/r/[id]">) {
  return (
    <Suspense fallback={<main className="page"><p className="muted">Loading the review</p></main>}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: PageProps<"/r/[id]">["params"] }) {
  const { id } = await params;
  return <ResultLoader id={id} />;
}
