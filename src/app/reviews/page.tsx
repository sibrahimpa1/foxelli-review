import Link from "next/link";
import { ReviewList } from "@/components/ReviewList";
import "../review.css";

export const metadata = { title: "Reviews · Cut review" };

export default function Reviews() {
  return (
    <main className="page rv">
      <div className="page-head">
        <h1>Reviewed episodes</h1>
        <p className="lead muted">Every episode reviewed in this workspace, newest first. Open one to play it next to its notes; nothing has to be run again.</p>
      </div>
      <ReviewList />
      <p className="small muted rv-terms">The twelve example cuts, with the strategists&apos; own notes beside the AI&apos;s, are under <Link href="/examples">Example cuts</Link>.</p>
    </main>
  );
}
