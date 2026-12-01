import { LoadResult } from "./LoadResult";
import { Rejecter, SourceMapResolve } from "./types";
import { Smipper } from "./Smipper";
import { load } from "./load";
import { rewriteLocalControl } from "./rewriteLocalControl";
import assert from "assert";
import sourceMap from "source-map";

function loadSourceMap(smipper: Smipper, path: string): Promise<sourceMap.SourceMapConsumer> {
    return load(smipper, path)
        .then((jsResult: LoadResult) => {
            const jsData = jsResult.contents;
            const baseUrl = jsResult.resolvedUrl;
            const idx = jsData.lastIndexOf("//# sourceMappingURL=");
            smipper.verbose("Got the file", jsData.length, idx);
            if (idx == -1) {
                return baseUrl + ".map";
            }

            const end = jsData.indexOf("\n", idx + 21);
            const mapUrl = jsData.substring(idx + 21, end === -1 ? jsData.length : end);
            const match = /^(data:.+\/.+;)base64,/.exec(mapUrl);
            if (match) {
                assert(match[1] !== undefined);
                return mapUrl.substring(match[1].length);
            }
            if (mapUrl.indexOf("://") != -1) {
                return mapUrl;
            }
            return new URL(mapUrl, baseUrl).href;
        })
        .then((mapUrl) => {
            if (mapUrl.startsWith("base64,")) {
                return Buffer.from(mapUrl.substring(7), "base64").toString();
            }
            return load(smipper, mapUrl).then((r) => r.contents);
        })
        .then(async (sourceMapData: string) => {
            const parsed = JSON.parse(sourceMapData);
            return await new sourceMap.SourceMapConsumer(parsed);
        });
}

// If a remote url fails to produce a source map, look for a file with the
// same basename under the current working directory and try that instead.
function loadSourceMapWithLocalFallback(smipper: Smipper, path: string): Promise<sourceMap.SourceMapConsumer> {
    return loadSourceMap(smipper, path).catch((err: unknown) => {
        if (!path.startsWith("http://") && !path.startsWith("https://")) {
            throw err;
        }
        let local: string;
        try {
            local = rewriteLocalControl(smipper, path);
        } catch (localErr: unknown) {
            smipper.verbose("No local fallback for", path, localErr);
            throw err;
        }
        smipper.verbose("Failed to load", path, err, "falling back to local file", local);
        return loadSourceMap(smipper, local);
    });
}

export function loadUri(smipper: Smipper, path: string): Promise<sourceMap.SourceMapConsumer> {
    if (path[0] === "/") {
        path = "file://" + path;
    }
    return new Promise((resolve: SourceMapResolve, reject: Rejecter) => {
        smipper.verbose("loading", path);
        if (!smipper.sourceMaps.has(path)) {
            smipper.sourceMaps.set(path, {
                resolvers: [resolve],
                rejecters: [reject]
            });
            loadSourceMapWithLocalFallback(smipper, path)
                .then((smap: sourceMap.SourceMapConsumer) => {
                    const pending = smipper.sourceMaps.get(path);
                    // sourceMaps.delete(path);
                    if (pending) {
                        pending.resolvers.forEach((func: SourceMapResolve) => {
                            func(smap);
                        });
                    }
                })
                .catch((err) => {
                    const pending = smipper.sourceMaps.get(path);
                    if (!pending) {
                        throw new Error("Gotta have pending");
                    }
                    // sourceMaps.delete(path);
                    pending.rejecters.forEach((func: (err: Error) => void) => {
                        func(err);
                    });
                });
        } else {
            const cur = smipper.sourceMaps.get(path);
            smipper.verbose("path is in source maps already", cur);

            if (!cur) {
                throw new Error("Gotta have cur");
            }
            cur.resolvers.push(resolve);
            cur.rejecters.push(reject);
        }
    });
}
