/** A numbered list of at most five lines, with the rest counted. */
export function numbered(items: string[]): string {
    const shown = items.slice(0, 5).map((item, index) => `${index + 1}. ${item}`);
    if (items.length > 5) shown.push(`   +${items.length - 5} more`);
    return shown.join("\n");
}
