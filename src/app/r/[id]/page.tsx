import { Suspense } from "react";
import { Opening, ResultLoader } from "@/components/ResultLoader";
import "../../review.css";

export default function ResultPage({ params }: PageProps<"/r/[id]">) {
  return (
    <Suspense fallback={<Opening />}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: PageProps<"/r/[id]">["params"] }) {
  const { id } = await params;
  return <ResultLoader id={id} />;
}
