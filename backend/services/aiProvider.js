
const { generateWithGemini } = require("./geminiService");
const { generateWithQwen } = require("./qwenService");

const providers = {
    gemini: generateWithGemini,
    qwen: generateWithQwen
};

function getAIProvider() {
    const primaryProvider = (
        process.env.AI_PROVIDER || "gemini"
    ).trim().toLowerCase();

    if (!providers[primaryProvider]) {
        throw new Error(
            `AI provider ${primaryProvider} is not supported.`
        );
    }

    const fallbackProvider =
        primaryProvider === "gemini" ? "qwen" : "gemini";

return async function generateWithFallback(
    prompt,
    validateResponse
) {
    if (typeof validateResponse !== "function") {
        throw new Error("Response validator must be a function.");
    }

    const attempts = [
        primaryProvider,
        fallbackProvider
    ];

        const failures = [];

        for (const providerName of attempts) {
            try {
           const generatedText = await providers[providerName](prompt);
                if (
                    typeof generatedText !== "string" ||
                    !generatedText.trim()
                ) {
                    throw new Error("Provider returned an empty response.");
                }
                 const validatedResponse = validateResponse(generatedText);
                if (providerName !== primaryProvider) {
                    console.info(
                        `[AI] Fallback provider ${providerName} succeeded.`
                    );
                }
return validatedResponse;

            } catch (error) {
                const message = error?.message || "Unknown provider error";

                failures.push({
                    provider: providerName,
                    message
                });

                console.warn(
                    `[AI] Provider ${providerName} failed: ${message}`
                );
            }
        }

        const error = new Error(
            "All AI providers failed. Unable to generate a response."
        );

        error.status = 502;
        error.providerErrors = failures;

        throw error;
    };
}

module.exports = { getAIProvider };
