"use client";
import { useEffect } from "react";

export default function NotifyParent() {
  useEffect(() => {
    if (window.parent !== window) {
      window.parent.postMessage(
        { type: "mcc-lead-submitted" },
        "https://mamascleaningcrew.com"
      );
    }
  }, []);
  return null;
}
