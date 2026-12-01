import { LoadResult } from "./LoadResult";
import { Smipper } from "./Smipper";
import { rewriteLocalControl } from "./rewriteLocalControl";
import fs from "fs";
import path from "path";
import process from "process";
import assert from "assert";

export async function load(smipper: Smipper, filePath: string): Promise<LoadResult> {
    smipper.verbose("load", filePath);
    if (filePath.startsWith("http://localcontrol.netflix.com/")) {
        filePath = rewriteLocalControl(smipper, filePath);
    }

    smipper.verbose(smipper.mappedUrls);
    const mapped = smipper.mappedUrls.get(filePath);
    if (mapped) {
        try {
            const ret = fs.readFileSync(mapped, "utf8");
            smipper.verbose("Loaded mapped url", filePath, mapped, "=>", ret.length);
            return { contents: ret, resolvedUrl: mapped };
        } catch (err: unknown) {
            assert(err instanceof Error);
            smipper.verbose("Failed to load mapped url", filePath, mapped, err.message);
            smipper.mappedUrls.delete(filePath);
        }
    }

    if (!filePath.includes("://")) {
        if (filePath[0] === "/" && fs.existsSync(filePath)) {
            filePath = `file://${filePath}`;
        } else if (fs.existsSync(filePath)) {
            filePath = `file://${path.join(process.cwd(), filePath)}`;
        } else {
            filePath = rewriteLocalControl(smipper, filePath);
        }
    } else if (filePath.startsWith("file:///") && !fs.existsSync(filePath.substring(7))) {
        filePath = rewriteLocalControl(smipper, filePath.substring(7));
    }

    if (filePath.startsWith("file:///")) {
        return {
            contents: fs.readFileSync(filePath.substring(7), "utf8"),
            resolvedUrl: filePath
        };
    }

    if (!filePath.startsWith("http://") && !filePath.startsWith("https://")) {
        throw new Error("Not a url");
    }

    if (smipper.cache && smipper.cacheKey) {
        const response = smipper.cache.get(smipper.cacheKey, filePath);
        if (response) {
            return { contents: response, resolvedUrl: filePath };
        }
        if (!smipper.cacheEntry) {
            smipper.cacheEntry = smipper.cache.create(smipper.cacheKey);
        }
    }

    async function get(): Promise<string> {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => {
            controller.abort();
        }, 10000);

        try {
            const response = await fetch(filePath, { signal: controller.signal });
            smipper.verbose(response.headers);
            if (!response.ok) {
                throw new Error(`Failed to fetch ${filePath}: ${response.status} ${response.statusText}`);
            }
            return (await response.text()) || "";
        } finally {
            clearTimeout(timeoutId);
        }
    }

    const response = await get();
    if (smipper.cacheEntry) {
        smipper.cacheEntry.add(filePath, response);
    }
    return { contents: response, resolvedUrl: filePath };
}

