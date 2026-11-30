// Build-time index of every editable page, for the /edit/ dashboard.
// Includes drafts (the normal collections hide them).
module.exports = class {
  data() {
    return { permalink: "/cms/pages.json", eleventyExcludeFromCollections: true };
  }
  render(data) {
    const pages = data.collections.all
      .filter((p) => p.inputPath.includes("/content/"))
      .map((p) => ({
        file: p.inputPath.replace(/^\.\//, ""),
        id: Number(p.data.id) || 0,
        title: p.data.title,
        section: p.data.section,
        layout: p.data.layout,
        slug: p.data.slug,
        order: p.data.order || 0,
        draft: !!p.data.draft,
        url: p.url,
      }))
      .sort((a, b) => a.section.localeCompare(b.section) || a.order - b.order);
    return JSON.stringify(pages);
  }
};
