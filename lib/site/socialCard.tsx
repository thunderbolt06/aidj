import { ImageResponse } from "next/og";

export const CARD_SIZE = { width: 1200, height: 630 };

/** The 1200x630 preview shown when a public page is shared: its kind, its title and the brand. */
export function socialCard(kind: string, title: string) {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 80,
          background: "radial-gradient(ellipse 80% 60% at 50% 115%, rgba(34,211,238,0.22), transparent), #05080f",
          color: "#e8f4f8",
        }}
      >
        <div style={{ display: "flex", fontSize: 32, color: "#8aa0ab" }}>{kind}</div>
        <div style={{ display: "flex", fontSize: title.length > 48 ? 68 : 84, fontWeight: 700, lineHeight: 1.1 }}>{title}</div>
        <div style={{ display: "flex", alignItems: "center", fontSize: 44, fontWeight: 700 }}>
          <span style={{ color: "#22d3ee", fontSize: 64, marginRight: 18 }}>∞</span>
          Ever<span style={{ color: "#22d3ee", marginLeft: -6 }}>play</span>
        </div>
      </div>
    ),
    CARD_SIZE
  );
}
