import { type MascotShape, mascotEyes, RAINBOW_ARCS } from "@contobot/tokens/look";
import Svg, { Circle, Ellipse, Path, Rect } from "react-native-svg";

/**
 * Lightweight colored silhouette matching each mascot's bounding box, drawn synchronously on frame 0 behind the real
 * felt image while it decodes. Uses the agent's exact color and B-014 eye contrast rule so there is never a white or
 * shapeless flash.
 */
export function MascotPreview({ shape, color, size }: { shape: MascotShape; color: string; size: number }) {
  const eyeColor = mascotEyes(color) === "brancos" ? "#FFFFFF" : "#18181B";
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100" accessible={false}>
      {shape === "arco-iris" ? (
        <>
          <Path
            d="M12 68 A38 38 0 0 1 88 68"
            fill="none"
            stroke={RAINBOW_ARCS[0]}
            strokeWidth={9}
            strokeLinecap="round"
          />
          <Path
            d="M21 68 A29 29 0 0 1 79 68"
            fill="none"
            stroke={RAINBOW_ARCS[1]}
            strokeWidth={9}
            strokeLinecap="round"
          />
          <Path
            d="M30 68 A20 20 0 0 1 70 68"
            fill="none"
            stroke={RAINBOW_ARCS[2]}
            strokeWidth={9}
            strokeLinecap="round"
          />
          <Path d="M10 66 Q10 56 22 56 L78 56 Q90 56 90 66 Q90 78 78 78 L22 78 Q10 78 10 66 Z" fill={color} />
          <Ellipse cx={41} cy={66} rx={3.6} ry={4.8} fill={eyeColor} />
          <Ellipse cx={59} cy={66} rx={3.6} ry={4.8} fill={eyeColor} />
        </>
      ) : (
        <>
          <ShapeBody shape={shape} color={color} />
          <Ellipse cx={41} cy={52} rx={4.2} ry={5.4} fill={eyeColor} />
          <Ellipse cx={59} cy={52} rx={4.2} ry={5.4} fill={eyeColor} />
        </>
      )}
    </Svg>
  );
}

function ShapeBody({ shape, color }: { shape: MascotShape; color: string }) {
  switch (shape) {
    case "nuvem":
      return (
        <Path
          d="M24 76 L76 76 A14 14 0 0 0 77 48 A20 20 0 0 0 42 36 A16 16 0 0 0 22 49 A14 14 0 0 0 24 76 Z"
          fill={color}
        />
      );
    case "gota":
      return <Path d="M50 12 C50 12 81 44 81 61 A31 27 0 1 1 19 61 C19 44 50 12 50 12 Z" fill={color} />;
    case "triangulo":
      return <Path d="M44 17 Q50 9 56 17 L85 71 Q90 83 77 83 L23 83 Q10 83 15 71 Z" fill={color} />;
    case "hexagono":
      return (
        <Path
          d="M32 14 Q36 10 42 10 L62 10 Q68 10 72 14 L89 41 Q93 48 89 55 L72 81 Q68 85 62 85 L42 85 Q36 85 32 81 L15 55 Q11 48 15 41 Z"
          fill={color}
        />
      );
    case "quadrado":
      return <Rect x={12} y={13} width={76} height={72} rx={20} fill={color} />;
    case "pentagono":
      return (
        <Path
          d="M45 14 Q50 10 55 14 L84 37 Q89 42 87 48 L76 80 Q74 86 67 86 L33 86 Q26 86 24 80 L13 48 Q11 42 16 37 Z"
          fill={color}
        />
      );
    case "circulo":
      return <Circle cx={50} cy={50} r={37} fill={color} />;
    case "losango":
      return <Path d="M45 13 Q50 8 55 13 L84 45 Q89 50 84 55 L55 87 Q50 92 45 87 L16 55 Q11 50 16 45 Z" fill={color} />;
    case "estrela":
      return (
        <Path
          d="M50 12 L61 35 L87 38 L68 56 L73 83 L50 70 L27 83 L32 56 L13 38 L39 35 Z"
          fill={color}
          stroke={color}
          strokeWidth={6}
          strokeLinejoin="round"
        />
      );
    case "torre":
      return (
        <Path
          d="M16 14 L28 14 L28 24 L42 24 L42 14 L58 14 L58 24 L72 24 L72 14 L84 14 Q88 14 88 18 L88 38 L80 44 L80 88 Q80 94 74 94 L26 94 Q20 94 20 88 L20 44 L12 38 L12 18 Q12 14 16 14 Z"
          fill={color}
        />
      );
    case "cadeado":
      return (
        <>
          <Path
            d="M31 44 L31 28 A19 19 0 0 1 69 28 L69 44"
            fill="none"
            stroke={color}
            strokeWidth={11}
            strokeLinecap="round"
          />
          <Rect x={14} y={40} width={72} height={54} rx={18} fill={color} />
        </>
      );
    default:
      return <Circle cx={50} cy={50} r={37} fill={color} />;
  }
}
