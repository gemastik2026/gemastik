"use client";

type PreviewData = {
  url: string;
  title: string;
  content: string;
  mediaType: string;
  byteSize: number;
  revisedAt: string;
  diff?: string;
  artifactUrls: { original?: string; normalized?: string; derivative?: string };
};

export function ResultPreview({ data }: { data: PreviewData }) {
  return <div className="flex flex-col gap-4">
    <div className="grid grid-cols-2 gap-2 text-sm">
      <dt className="text-muted-foreground">URL</dt>
      <dd className="truncate">{data.url}</dd>
      <dt className="text-muted-foreground">Title</dt>
      <dd>{data.title}</dd>
      <dt className="text-muted-foreground">Media Type</dt>
      <dd>{data.mediaType}</dd>
      <dt className="text-muted-foreground">Size</dt>
      <dd>{(data.byteSize / 1024).toFixed(1)} KB</dd>
      <dt className="text-muted-foreground">Diperbarui</dt>
      <dd>{new Date(data.revisedAt).toLocaleString()}</dd>
    </div>

    {data.diff ? <details>
      <summary className="cursor-pointer text-sm font-medium">Perubahan dari hasil sebelumnya</summary>
      <pre className="mt-2 overflow-auto rounded-lg border bg-muted p-3 text-xs">{data.diff}</pre>
    </details> : null}

    <div className="text-sm font-medium">Content Preview</div>
    <div className="prose prose-sm max-w-none rounded-lg border bg-muted p-4" dangerouslySetInnerHTML={{ __html: data.content }} />

    {Object.entries(data.artifactUrls).filter(([, url]) => url).length > 0 ? <div className="flex flex-wrap gap-2">
      {data.artifactUrls.original ? <a href={data.artifactUrls.original} className="text-sm underline">Original</a> : null}
      {data.artifactUrls.normalized ? <a href={data.artifactUrls.normalized} className="text-sm underline">Normalized</a> : null}
      {data.artifactUrls.derivative ? <a href={data.artifactUrls.derivative} className="text-sm underline">Derivative</a> : null}
    </div> : null}
  </div>;
}
