import { ReviewApp } from "@/components/ReviewApp";
import { USE_BLOB } from "@/review/storage";
import "./review.css";

export default function Home() {
  return <ReviewApp uploadMode={USE_BLOB ? "blob" : "direct"} />;
}
