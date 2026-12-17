

const { getAIProvider } = require("./aiProvider");

async function generate({ pages }, learningGoal) {
  if (!Array.isArray(pages) || pages.length === 0) {
    const error = new Error("No documentation pages were supplied.");
    error.status = 422;
    throw error;
  }

  // 1. Prepare documentation context, including section mappings.
  const documentationContext = pages.map((page, index) => `
DOCUMENTATION PAGE ${index + 1}

Source URL:
${page.url}

Available sections and their exact URLs:
${(page.sections || [])
  .map(section => `${section.heading} - ${section.url}`)
  .join("\n")}

Available headings:
${page.headings.join("\n")}

Extracted content:
${page.content}

Available links:
${(page.links || [])
  .map(link => `${link.text} - ${link.url}`)
  .join("\n")}
`).join("\n\n--------------------------------\n\n");

  // 2. Keep source mappings for response validation.
  const headingSources = pages.map(page => ({
    url: page.url,
    sections: page.sections || [],
  }));

  try {
    const providerName = process.env.AI_PROVIDER || "gemini";

    const apiKey = providerName === "qwen"
      ? process.env.BHARATCODE_API_KEY
      : process.env.GEMINI_API_KEY;

    if (!apiKey) {
      const error = new Error(
        `${providerName === "qwen" ? "BHARATCODE_API_KEY" : "GEMINI_API_KEY"} is missing from .env.`
      );
      error.status = 500;
      throw error;
    }

    const generateWithAI = getAIProvider();

    console.log("Starting AI generation:", providerName);

    const generatedText = await generateWithAI(
      `You are Dockpath, a documentation navigation guide.

Your task is to create a personalized reading path using the supplied
documentation pages.

Each page contains its URL, headings, extracted content, and section
mappings that associate headings with their exact URLs.

LEARNING PATH INSTRUCTIONS:
1. Understand the learner's goal before selecting topics.
2. Compare headings and content across ALL supplied pages.
3. Select exactly three distinct and relevant topics.
4. Arrange topics in a sensible learning order.
5. You may select multiple topics from the same page.
6. Avoid navigation headings and unrelated sections.
7. Never select the same heading more than once.
8. Prefer specific relevant headings over broad parent headings.
4. Arrange topics in a sensible learning order.
5. You may select multiple topics from the same page.
6. Avoid navigation headings and unrelated sections.
7. Never select the same heading more than once.
8. Prefer specific relevant headings over broad parent headings.

FOR EACH SELECTED TOPIC:
- "heading": Use the exact wording from the supplied headings or extracted content.
- "url": Find the exact heading in the supplied section mappings and use its associated URL.
- Preserve the complete URL, including any section anchor (#).
- If the heading has no anchor, use its associated source page URL.
- If multiple sections have the same heading, choose the most relevant one.
- "whyRead": Explain why this section is useful.
- "focus": Explain what to pay attention to.

IMPORTANT RULES:
- Every heading must exist in the supplied headings or extracted content.
- Every URL must match the section mapping for the selected heading.
- Never invent or modify headings or URLs.
- Never use a parent page URL when a specific section URL is available.
- Base explanations only on supplied documentation content.

Return only valid JSON with this exact structure:

{
  "learningPath": [
    {
      "step": 1,
      "heading": "Exact documentation heading",
      "url": "Exact section URL",
      "whyRead": "Why this section helps",
      "focus": "What to look for"
    },
    {
      "step": 2,
      "heading": "Exact documentation heading",
      "url": "Exact section URL",
      "whyRead": "Why this section helps",
      "focus": "What to look for"
    },
    {
      "step": 3,
      "heading": "Exact documentation heading",
      "url": "Exact section URL",
      "whyRead": "Why this section helps",
      "focus": "What to look for"
    }
  ]
}

The learningPath array must contain exactly three steps numbered 1, 2 and 3.

LEARNING GOAL:
${learningGoal}

SUPPLIED DOCUMENTATION:
${documentationContext}`
    );

    console.log("AI generation completed:", Boolean(generatedText));
console.log("Parsing AI response now");
    if (!generatedText) {
      const error = new Error(
        "The learning path generator returned an empty result."
      );
      error.status = 502;
      throw error;
    }

    let response;

    try {
      response = JSON.parse(generatedText);
    } catch {
      const error = new Error(
        "The learning path generator returned invalid JSON."
      );
      error.status = 502;
      throw error;
    }

    const steps = response?.learningPath;

    const isValidResponse =
      response &&
      typeof response === "object" &&
      !Array.isArray(response) &&
      Array.isArray(steps) &&
      steps.length === 3 &&
      new Set(steps.map(step => step?.heading)).size === 3 &&
      steps.every((step, index) =>
        step &&
        typeof step === "object" &&
        step.step === index + 1 &&
        typeof step.heading === "string" &&
        typeof step.url === "string" &&
        headingSources.some(page => {
          const matchingSection = page.sections.find(
            section => section.heading === step.heading
          );

          return (
            matchingSection &&
            matchingSection.url === step.url
          );
        }) &&
        typeof step.whyRead === "string" &&
        step.whyRead.trim() &&
        typeof step.focus === "string" &&
        step.focus.trim()
      );
if (!isValidResponse) {
  console.log("AI response:", JSON.stringify(response, null, 2));
  console.log("Section mappings:", JSON.stringify(headingSources, null, 2));
      const error = new Error(
        "The learning path generator returned an invalid structure."
      );
      error.status = 502;
      throw error;
    }

    return response.learningPath;

  } catch (error) {
    if (error.status) {
      throw error;
    }

    console.error("Learning path generation error:", error);

    const generationError = new Error(
      "The learning path could not be generated."
    );
    generationError.status = 502;
    throw generationError;
  }
}

module.exports = { generate };
