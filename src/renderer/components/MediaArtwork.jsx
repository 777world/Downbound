import React, { useState } from "react";
import { LuFilm } from "react-icons/lu";

export default function MediaArtwork({ src, alt, className }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    <img src={src} alt={alt} className={className} decoding="async" onError={() => setFailed(true)} />
  ) : (
    <div className={className + " fallback"} aria-hidden="true"><LuFilm /></div>
  );
}

