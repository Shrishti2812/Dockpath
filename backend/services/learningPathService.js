
const { getAIProvider } = require("./aiProvider");

function normalize(value) {
  return value
    ?.toString()
    .trim()
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\s+/g, " ")
    .replace(/[^\w\s+#.-]/g, "");
}

// Resolve specific article links before broader section headings.
function resolveSectionUrl(heading, pages, pageNumber) {
  const target = normalize(heading);

  // Prefer the page identified by the AI's pageNumber.
  const preferredIndex = Number(pageNumber) - 1;

  const orderedPages =
    Number.isInteger(preferredIndex) &&
    preferredIndex >= 0 &&
    preferredIndex < pages.length
      ? [
          pages[preferredIndex],
          ...pages.filter((_, index) => index !== preferredIndex),
        ]
      : pages;

  // First check exact article links.
  for (const page of orderedPages) {
    const link = (page.links || []).find(
      item =>
        normalize(item.text) === target &&
        item.url &&
        item.url !== page.url
    );

    if (link) {
      return link.url;
    }
  }

  // Then check exact section headings.
  for (const page of orderedPages) {
    const section = (page.sections || []).find(
      item =>
        normalize(item.heading) === target &&
        item.url
    );

    if (section) {
      return section.url;
    }
  }

  // Check remaining article links.
  for (const page of orderedPages) {
    const link = (page.links || []).find(
      item =>
        normalize(item.text) === target &&
        item.url
    );

    if (link) {
      return link.url;
    }
  }

  // Finally, check general page headings.
  for (const page of orderedPages) {
    if (
      (page.headings || []).some(
        item => normalize(item) === target
      )
    ) {
      return page.url;
    }
  }

  return null;
}

async function generate({ pages }, learningGoal) {
  if (!Array.isArray(pages) || pages.length === 0) {
    const error = new Error("No documentation pages were supplied.");
    error.status = 422;
    throw error;
  }

  // Prepare documentation context with original section and article URLs.
  const documentationContext = pages.map((page, index) => `
DOCUMENTATION PAGE ${index + 1}

Source URL:
${page.url}

Available sections and their exact URLs:
${(page.sections || [])
  .map(section => `${section.heading} - ${section.url}`)
  .join("\n")}

Available headings:
${(page.headings || []).join("\n")}

Extracted content:
${page.content || ""}

Available article links:
${(page.links || [])
  .map(link => `${link.text} - ${link.url}`)
  .join("\n")}
`).join("\n\n--------------------------------\n\n");

  try {
    const generateWithAI = getAIProvider();

    // Generate and validate inside the provider attempt.
    const response = await generateWithAI(
      `You are Dockpath, an intelligent documentation learning-path generator.

Your task is to create a focused reading path that helps the user achieve their exact learning goal using only the supplied documentation.

The documentation contains extracted content, section headings, article links, and their original URLs.

LEARNING PATH REQUIREMENTS:

1. Generate up to 3 distinct learning steps. Relevance is more important than the number of steps.
2. Every step must directly contribute to the user's stated learning goal.
3. Prioritize specific concepts and dedicated documentation articles over broad introductory or parent sections.
4. Do not include generic introductions, history, installation, or setup topics unless they are genuinely necessary to understand the requested concepts.
5. Do not add prerequisites merely because they appear earlier in the documentation. Include them only when they are necessary for the requested goal.
6. If the goal contains multiple related concepts, cover them in a logical order without repeating the same concept.
7. Keep every step within the user's requested scope. Do not expand the goal into loosely related topics.
8. Keep selected topics within the programming language and documentation context relevant to the user's goal. Do not introduce concepts from another programming language unless the user explicitly requests a comparison or multiple languages.
9. Do not invent concepts, headings, article titles, or URLs.
10. If the documentation does not contain enough relevant material, return fewer steps rather than filling the path with unrelated topics.
11. If no supplied documentation meaningfully covers the learning goal, return an empty learningPath array.
12. If the goal names several terms (e.g. "methods and functions"), include at least one step for each term the documentation covers. Do not treat named terms as duplicates. This overrides the rules about repetition and mixing languages.

TOPIC AND SOURCE SELECTION:

- Prefer dedicated article links that directly cover the requested concept.
- Otherwise, use the most relevant extracted section heading.
- Prefer a specific subsection over its broad parent section.
- Judge relevance using the actual documentation content, not just similarities between heading names and the learning goal.
- Article link titles are valid headings, even if they are absent from the extracted section headings.
- Do not select navigation links, promotional links, unrelated tutorials, or general website pages.
- Do not repeat the same topic using slightly different heading names.
- Do not select an entire broad tutorial when a more specific article or section is available.
- Use ONLY headings or article titles that appear in the supplied documentation.
- Copy the heading or article title exactly as supplied, including its wording.
- Never combine two headings or create a new heading.
- Verify that each selected heading exists on the stated documentation page.

LEARNING ORDER:

- Arrange selected topics in an order that makes sense for learning.
- Start with a foundational concept only when it is needed.
- Follow it with more specific concepts that build on it.
- Do not force a beginner-to-advanced sequence if the user's goal is already specific.

FOR EACH STEP:

- "heading": Use the exact heading or article link title from the supplied documentation.
- "whyRead": Briefly explain how this specific topic contributes to the user's learning goal.
- "focus": Give concrete concepts or details the user should pay attention to while reading.
- "pageNumber": The DOCUMENTATION PAGE number the heading was taken from.

URL RULES:

- Never generate, modify, or guess URLs.
- Select only headings or article titles that exist in the supplied documentation.
- The backend will resolve each selected heading to its original extracted URL.

OUTPUT RULES:

Return only valid JSON. Do not include Markdown fences, explanations, or additional text.

Use exactly this structure:

{
  "learningPath": [
    {
      "step": 1,
      "pageNumber": 1,
      "heading": "Exact documentation heading or article title",
      "whyRead": "Why this topic is relevant",
      "focus": "What to focus on while reading"
    }
  ]
}

Step numbers must start at 1 and be consecutive.
Return between 0 and 3 steps.

LEARNING GOAL:
${learningGoal}

SUPPLIED DOCUMENTATION:
${documentationContext}`,
      generatedText => {
        if (
          typeof generatedText !== "string" ||
          !generatedText.trim()
        ) {
          throw new Error(
            "The learning path generator returned an empty result."
          );
        }

        let parsedResponse;

        try {
          parsedResponse = JSON.parse(generatedText);
        } catch {
          throw new Error(
            "The learning path generator returned invalid JSON."
          );
        }

        const steps = parsedResponse?.learningPath;

        const isValidResponse =
          parsedResponse &&
          typeof parsedResponse === "object" &&
          !Array.isArray(parsedResponse) &&
          Array.isArray(steps) &&
          steps.length <= 3 &&
          new Set(
            steps.map(step => normalize(step?.heading))
          ).size === steps.length &&
          steps.every((step, index) =>
            step &&
            step.step === index + 1 &&
            Number.isInteger(step.pageNumber) &&
            step.pageNumber >= 1 &&
            step.pageNumber <= pages.length &&
            typeof step.heading === "string" &&
            step.heading.trim().length > 0 &&
            typeof step.whyRead === "string" &&
            step.whyRead.trim().length > 0 &&
            typeof step.focus === "string" &&
            step.focus.trim().length > 0
          );

        if (!isValidResponse) {
          throw new Error(
            "The learning path generator returned an invalid structure."
          );
        }

        return parsedResponse;
      }
    );

    const steps = response.learningPath;

    if (steps.length === 0) {
      const error = new Error(
        "No relevant learning topics were found in the supplied documentation."
      );
      error.status = 422;
      throw error;
    }

    // Resolve each generated heading to its original documentation URL.
    const resolvedSteps = steps.map(step => ({
      ...step,
      url: resolveSectionUrl(
        step.heading,
        pages,
        step.pageNumber
      ),
    }));

    const unresolvedSteps = resolvedSteps.filter(
      step => !step.url
    );

    if (unresolvedSteps.length > 0) {
      console.error("Unmatched documentation topics:", {
        unresolved: unresolvedSteps.map(step => ({
          heading: step.heading,
          pageNumber: step.pageNumber,
        })),
        availableHeadings: pages.map((page, index) => ({
          pageNumber: index + 1,
          headings: [
            ...(page.headings || []),
            ...(page.sections || []).map(section => section.heading),
            ...(page.links || []).map(link => link.text),
          ],
        })),
      });

      const error = new Error(
        "One or more generated topics could not be matched to their documentation URLs."
      );
      error.status = 502;
      throw error;
    }

    return resolvedSteps;

  } catch (error) {
    if (error.status) {
      throw error;
    }

    const generationError = new Error(
      "The learning path could not be generated."
    );
    generationError.status = 502;
    throw generationError;
  }
}

module.exports = { generate };
