import { useEffect, useState } from "react";
import { loadImage } from "../../lib/storage";
import { imagesAPI } from "../../lib/api";
import { loadCardPhoto } from "../../lib/collectionPhotos";

export default function BatchPhoto({ imageId, inlineImage, alt = "Card photo", optional = false }) {
  const [image, setImage] = useState(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setImage(null);
    setFailed(false);
    if (imageId && !inlineImage) {
      loadCardPhoto(imageId, loadImage, imagesAPI)
        .then((value) => { if (!cancelled) setImage(value); })
        .catch(() => { if (!cancelled) setFailed(true); });
    }
    return () => { cancelled = true; };
  }, [imageId, inlineImage]);
  const src = inlineImage || image;
  return src && !failed ? <img className="batch-photo" src={src} alt={alt} onError={() => setFailed(true)} />
    : <span className="batch-photo batch-photo-missing">{imageId ? "Photo unavailable" : optional ? "Optional photo" : "Photo needed"}</span>;
}
