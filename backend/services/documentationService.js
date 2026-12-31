
const { selectLinksWithAI } = require("./linkSelectionService");
const dns = require("node:dns/promises");
const net = require("node:net");
const cheerio = require("cheerio");

const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_PAGES = 5;
const MAX_COMBINED_CHARS = 30000;
const MAX_CHARS_PER_PAGE = Math.floor(
    MAX_COMBINED_CHARS / MAX_PAGES
);

class ServiceError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

// Check whether an IP address is publicly routable.
function isPublicAddress(address) {
    const version = net.isIP(address);

    if (version === 4) {
        const octets = address.split(".").map(Number);

        const value = octets.reduce(
            (total, octet) => total * 256 + octet,
            0
        );

        const blockedRanges = [
            ["0.0.0.0", 8],
            ["10.0.0.0", 8],
            ["100.64.0.0", 10],
            ["127.0.0.0", 8],
            ["169.254.0.0", 16],
            ["172.16.0.0", 12],
            ["192.0.0.0", 24],
            ["192.0.2.0", 24],
            ["192.88.99.0", 24],
            ["192.168.0.0", 16],
            ["198.18.0.0", 15],
            ["198.51.100.0", 24],
            ["203.0.113.0", 24],
            ["224.0.0.0", 4],
            ["240.0.0.0", 4],
        ];

        return !blockedRanges.some(([network, prefix]) => {
            const base = network.split(".").map(Number).reduce(
                (total, octet) => total * 256 + octet,
                0
            );

            const mask = (0xffffffff << (32 - prefix)) >>> 0;

            return (value & mask) === (base & mask);
        });
    }

    if (version === 6) {
        const normalized = address.toLowerCase();
        const parts = normalized.split(":");

        const firstHextet = Number.parseInt(parts[0], 16);
        const secondHextet = Number.parseInt(parts[1] || "0", 16);

        // Allow global unicast addresses in 2000::/3 only.
        if (
            !Number.isFinite(firstHextet) ||
            firstHextet < 0x2000 ||
            firstHextet > 0x3fff
        ) {
            return false;
        }

        // Block special-purpose 2001::/23 addresses.
        if (
            firstHextet === 0x2001 &&
            secondHextet <= 0x01ff
        ) {
            return false;
        }

        // Block 6to4 addresses.
        if (firstHextet === 0x2002) {
            return false;
        }

        // Block documentation address range.
        if (firstHextet === 0x3fff) {
            return false;
        }

        return true;
    }

    return false;
}

// Validate URL protocol, hostname and resolved IP addresses.
async function validatePublicUrl(value) {
    let url;

    try {
        url = new URL(value);
    } catch {
        throw new ServiceError(
            400,
            "documentationUrl must be a valid URL."
        );
    }

    if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
    ) {
        throw new ServiceError(
            400,
            "documentationUrl must be a public HTTP or HTTPS URL."
        );
    }

    const hostname = url.hostname
        .toLowerCase()
        .replace(/\.$/, "");

    if (
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal")
    ) {
        throw new ServiceError(
            400,
            "documentationUrl must point to a public website."
        );
    }

    const addressHost =
        hostname.startsWith("[") && hostname.endsWith("]")
            ? hostname.slice(1, -1)
            : hostname;

    let addresses;

    try {
        addresses = net.isIP(addressHost)
            ? [{ address: addressHost }]
            : await dns.lookup(addressHost, { all: true });
    } catch {
        throw new ServiceError(
            400,
            "documentationUrl hostname could not be resolved."
        );
    }

    if (
        !addresses.length ||
        addresses.some(({ address }) => !isPublicAddress(address))
    ) {
        throw new ServiceError(
            400,
            "documentationUrl must point to a public website."
        );
    }

    return url;
}

// Fetch HTML while enforcing redirect and response-size limits.
async function readPage(url) {
    for (let redirects = 0; redirects <= 5; redirects += 1) {
        let response;

        try {
            response = await fetch(url, {
                headers: {
                    "User-Agent": "DocPath-Prototype/1.0",
                    "Accept": "text/html, application/xhtml+xml, text/plain",
                },
                redirect: "manual",
                signal: AbortSignal.timeout(10000),
            });
        } catch {
            throw new ServiceError(
                502,
                "Unable to fetch documentation page."
            );
        }

        if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get("location");

            if (!location || redirects === 5) {
                throw new ServiceError(
                    502,
                    "Documentation page redirected too many times."
                );
            }

            try {
                const redirectUrl = new URL(location, url).toString();
                url = await validatePublicUrl(redirectUrl);
            } catch (error) {
                if (error instanceof ServiceError) {
                    throw error;
                }

                throw new ServiceError(
                    502,
                    "Documentation page returned an invalid redirect."
                );
            }

            continue;
        }

        if (!response.ok) {
            throw new ServiceError(
                502,
                `Documentation site returned status ${response.status}.`
            );
        }

        const contentType = (
            response.headers.get("content-type") || ""
        ).toLowerCase();

        if (
            contentType &&
            !contentType.includes("text/html") &&
            !contentType.includes("application/xhtml+xml") &&
            !contentType.includes("text/plain") &&
            !contentType.includes("text/markdown")
        ) {
            throw new ServiceError(
                415,
                "Documentation page does not contain supported text content."
            );
        }

        const contentLength = Number(
            response.headers.get("content-length")
        );

        if (
            Number.isFinite(contentLength) &&
            contentLength > MAX_PAGE_BYTES
        ) {
            await response.body?.cancel();

            throw new ServiceError(
                413,
                "Documentation page is too large."
            );
        }

        const chunks = [];
        let totalBytes = 0;

        try {
            for await (const chunk of response.body) {
                totalBytes += chunk.length;

                if (totalBytes > MAX_PAGE_BYTES) {
                    await response.body.cancel();

                    throw new ServiceError(
                        413,
                        "Documentation page is too large."
                    );
                }

                chunks.push(chunk);
            }
        } catch (error) {
            if (error instanceof ServiceError) {
                throw error;
            }

            throw new ServiceError(
                502,
                "Unable to read documentation page."
            );
        }

        return {
            html: Buffer.concat(chunks).toString("utf8"),
            finalUrl: url,
        };
    }

    throw new ServiceError(
        502,
        "Unable to fetch documentation page."
    );
}

// Clean Markdown heading syntax.
function cleanHeading(value) {
    return value
        .replace(/\s*\{%[\s\S]*?%\}/g, "")
        .replace(/\s*\{(?=[#.])[^}]*\}\s*$/, "")
        .trim();
}

// Extract page content, headings, sections and documentation links.
async function fetchAndExtract(value) {
    const validatedUrl = await validatePublicUrl(value);
    const { html, finalUrl } = await readPage(validatedUrl);

    const $ = cheerio.load(html);

    // Collect same-domain HTML links before removing navigation.
    const links = $("a[href]")
        .map((_, element) => {
            const href = $(element).attr("href");

            if (!href) return null;

            try {
                const linkUrl = new URL(href, finalUrl);

                if (
                    !["http:", "https:"].includes(linkUrl.protocol) ||
                    linkUrl.hostname !== finalUrl.hostname
                ) {
                    return null;
                }

                return {
                    text:
                        $(element).text().trim() ||
                        $(element).attr("aria-label") ||
                        $(element).attr("title") ||
                        "",
                    url: linkUrl.toString(),
                };
            } catch {
                return null;
            }
        })
        .get()
        .filter(Boolean);

    // Preserve noscript content for fallback extraction.
    const noScriptContent = $("noscript").text().trim();

    // Extract Markdown links from noscript content.
    const markdownLinks = [
        ...noScriptContent.matchAll(
            /\[([^\]]+)\]\((https?:\/\/[^)\s]+|\/[^)\s]+)\)/g
        ),
    ]
        .map(match => {
            try {
                const linkUrl = new URL(match[2], finalUrl);

                if (
                    !["http:", "https:"].includes(linkUrl.protocol) ||
                    linkUrl.hostname !== finalUrl.hostname
                ) {
                    return null;
                }

                return {
                    text: match[1].trim(),
                    url: linkUrl.toString(),
                };
            } catch {
                return null;
            }
        })
        .filter(Boolean);

    // Combine HTML and Markdown links and remove duplicates.
    const uniqueLinks = [
        ...new Map(
            [...links, ...markdownLinks].map(link => [
                link.url,
                link,
            ])
        ).values(),
    ];

    // Remove irrelevant HTML elements.
    $("script, style, nav, footer, header, noscript, iframe, svg").remove();

    // Remove promotional and non-documentation containers.
    $(
        [
            '[class*="advertisement"]',
            '[class*="advert-"]',
            '[id*="advertisement"]',
            '[class*="banner"]',
            '[class*="newsletter"]',
            '[class*="popup"]',
            '[class*="modal"]',
            '[class*="sponsor"]',
            '[class*="promotion"]',
            '[class*="related-post"]',
            '[class*="recommended-article"]',
        ].join(",")
    ).remove();

    // Prefer an article or main container containing headings.
    let contentElement = $("article, [role='main'], main")
        .filter((_, element) => {
            return $(element).find(
                "h1, h2, h3, h4, h5, h6"
            ).length > 0;
        })
        .first();

    if (!contentElement.length) {
        contentElement = $("body");
    }

    let content = contentElement
        .text()
        .replace(/\s+/g, " ")
        .trim();

    // Fall back to noscript content when HTML content is empty.
    if (!content && noScriptContent) {
        const fallbackDocument = cheerio.load(noScriptContent);

        fallbackDocument(
            "script, style, nav, footer, header, iframe, svg"
        ).remove();

        content = fallbackDocument("body")
            .text()
            .replace(/\s+/g, " ")
            .trim();
    }

    // Extract headings and corresponding section URLs.
    const sections = contentElement
        .find("h1, h2, h3, h4, h5, h6")
        .map((_, element) => {
            const heading = $(element)
                .text()
                .replace(/\s*\{%[\s\S]*?%\}/g, "")
                .replace(/\s+/g, " ")
                .trim();

            if (!heading) return null;

            const id = $(element).attr("id");

            return {
                heading,
                url: id
                    ? `${finalUrl.toString()}#${encodeURIComponent(id)}`
                    : finalUrl.toString(),
            };
        })
        .get()
        .filter(Boolean);

    let headings = sections.map(section => section.heading);

    // Fall back to Markdown headings when HTML headings are unavailable.
    if (headings.length === 0 && noScriptContent) {
        sections.push(
            ...noScriptContent
                .split(/\r?\n/)
                .map(line => line.trim())
                .filter(line => /^#{1,6}\s+/.test(line))
                .map(line => ({
                    heading: cleanHeading(
                        line.replace(/^#{1,6}\s+/, "")
                    ),
                    url: finalUrl.toString(),
                }))
                .filter(section => section.heading)
        );

        headings = sections.map(section => section.heading);
    }

    if (!content) {
        throw new ServiceError(
            422,
            "No documentation content could be extracted."
        );
    }

    return {
        url: finalUrl.toString(),
        headings,
        sections,
        content,
        links: uniqueLinks,
    };
}

// Fetch the main documentation page and relevant child pages.
async function fetchDocumentation(value, learningGoal) {
    if (
        typeof value !== "string" ||
        !value.trim() ||
        typeof learningGoal !== "string" ||
        !learningGoal.trim()
    ) {
        throw new ServiceError(
            400,
            "A valid documentation URL and learning goal are required."
        );
    }

    // Step 1: Fetch the main page.
    const mainPage = await fetchAndExtract(value);

    const visitedUrls = new Set([mainPage.url]);

    // Step 2: Select relevant documentation links using AI.
    let selectedLinks = [];

    try {
        selectedLinks = await selectLinksWithAI(
            mainPage.links,
            learningGoal,
            mainPage.url
        );
    } catch {
        // Avoid keyword-based selection of potentially unrelated pages.
        selectedLinks = [];
    }

    // Keep homepage content available as a fallback.
    const mainPageContent = mainPage.content.slice(
        0,
        MAX_CHARS_PER_PAGE
    );

    const pages = [];
    let totalChars = 0;

    // Step 3: Fetch selected child pages.
    for (const link of selectedLinks) {
        if (pages.length >= MAX_PAGES) break;

        const remainingChars = MAX_COMBINED_CHARS - totalChars;

        if (remainingChars <= 0) break;

        try {
            const validatedUrl = await validatePublicUrl(link.url);
            const normalizedUrl = validatedUrl.toString();

            if (visitedUrls.has(normalizedUrl)) continue;

            visitedUrls.add(normalizedUrl);

            const page = await fetchAndExtract(normalizedUrl);

            // Also avoid duplicate pages reached through redirects.
            if (visitedUrls.has(page.url) && page.url !== normalizedUrl) {
                continue;
            }

            visitedUrls.add(page.url);

            const pageContent = page.content.slice(
                0,
                Math.min(MAX_CHARS_PER_PAGE, remainingChars)
            );

            if (!pageContent) continue;

            pages.push({
                url: page.url,
                headings: page.headings,
                content: pageContent,
                sections: page.sections,
                links: page.links,
            });

            totalChars += pageContent.length;
        } catch {
            // Continue processing other selected pages.
            continue;
        }
    }

    // Step 4: Use the homepage if no child pages were successfully fetched.
    if (pages.length === 0) {
        pages.push({
            url: mainPage.url,
            headings: mainPage.headings,
            content: mainPageContent,
            sections: mainPage.sections,
            links: mainPage.links,
        });
    }

    return {
        pages,
        headings: pages.flatMap(page => page.headings),
        sections: pages.flatMap(page => page.sections),
        content: pages
            .map(page => page.content)
            .join("\n\n")
            .slice(0, MAX_COMBINED_CHARS),
    };
}

module.exports = {
    fetchAndExtract,
    fetchDocumentation,
};
