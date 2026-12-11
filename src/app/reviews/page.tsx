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
    </main>
  );
}
