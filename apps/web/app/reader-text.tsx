const headingTags = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

export default function ReaderText({text}: {text: string}) {
  return <div className="reader-text">{text.replace(/\r\n?/g, '\n').split(/(^#{1,6}[\t ]+.+$)/m).flatMap((part, index) => {
    const heading = /^(#{1,6})[\t ]+(.+?)(?:[\t ]+#+)?[\t ]*$/.exec(part);
    if (heading) {
      const Heading = headingTags[heading[1].length - 1];
      return [<Heading key={index}>{heading[2].replace(/\s*\[break\]\s*/gi, ' ').trim()}</Heading>];
    }
    // Blank lines separate paragraphs; single line breaks (lists, addresses) are kept.
    return part.split(/\n[\t ]*\n+/).map(paragraph => paragraph.trim()).filter(Boolean)
      .map((paragraph, offset) => <p key={`${index}-${offset}`}>{paragraph}</p>);
  })}</div>;
}
