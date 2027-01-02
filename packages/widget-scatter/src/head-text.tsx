import type { Head } from "./heads";

/** The name of a measure over its figures. One that does not fit in two lines is read on pointing. */
export const HeadText = ({ text, head: { width } }: { text: string; head: Head }) =>
  width === null ? (
    <span>{text}</span>
  ) : (
    <span title={text} className={`ml-auto line-clamp-2 whitespace-normal ${width}`}>
      {text}
    </span>
  );
