
const OpenAI = require("openai");

async function generateWithQwen(prompt) {
    if (!process.env.BHARATCODE_API_KEY) {
    throw new Error("BHARATCODE_API_KEY is missing.");
}
    const client = new OpenAI({
        apiKey: process.env.BHARATCODE_API_KEY,
        baseURL: "https://bharatcode.ai/api/model/v1"
    });
 
    const response = await client.responses.create({
        model: "glm-5.3-flash",
        input: prompt,
        text: {
            format: {
                type: "json_object"
            }
        },
        store: false
    });
    
const output = response.output_text;


return output;
}

module.exports = { generateWithQwen };