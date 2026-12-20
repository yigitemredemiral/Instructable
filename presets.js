// ============================================================
//  PRESETS — Dog Face, Heart, Whale (from dataset.json) + Paper Cup.
//  Each step has a matching reference PNG under images/<model>/stepN.png.
// ============================================================
window.PRESETS = {
  "dog-face": {
    name: "🐶 Dog face (5 steps)",
    context: "Square paper, white side up, turned like a diamond. Coloured side is on the back.",
    steps: [
      {
        title: "Fold top corner down",
        instruction: "Start with a white diamond and fold the top corner down to meet the bottom corner.",
        looks_like: "An upside-down coloured triangle with the long flat folded edge along the top and the point facing down.",
        mistakes: [
          "Triangle points up -> rotate so the flat folded edge is at the top.",
          "White side still outside -> unfold, flip white-side-up, fold again.",
          "Rectangle -> folded edge to edge; unfold and fold corner to corner."
        ],
        image: "images/dog/step1.png"
      },
      {
        title: "Fold left ear down",
        instruction: "Fold the left corner down at a slight outward angle for the left floppy ear.",
        looks_like: "Upside-down coloured triangle with the left corner folded down as a floppy ear; right corner still sticks out.",
        mistakes: [
          "Ear folded behind -> fold it forward toward you.",
          "Ear overlaps the centre -> angle it slightly outward."
        ],
        image: "images/dog/step2.png"
      },
      {
        title: "Fold right ear down",
        instruction: "Fold the right corner down at the same angle for the matching right ear.",
        looks_like: "Symmetric puppy face with both left and right floppy ears folded down evenly and a pointed chin at the bottom.",
        mistakes: [
          "Ears are uneven -> match the right ear's angle and size to the left ear."
        ],
        image: "images/dog/step3.png"
      },
      {
        title: "Fold front bottom tip up",
        instruction: "Fold only the front bottom tip up a little for the dog's nose.",
        looks_like: "Small white upward triangle at the bottom front for the snout, with the back bottom tip still pointing down.",
        mistakes: [
          "Folded both bottom layers together -> unfold and lift only the front layer.",
          "Folded way too high -> make it a small nose triangle."
        ],
        image: "images/dog/step4.png"
      },
      {
        title: "Round the top edge behind",
        instruction: "Fold the top edge slightly behind to round the top of the head.",
        looks_like: "Finished puppy face: rounded/flat top head, two symmetric coloured floppy ears, and a small white snout triangle at the bottom.",
        mistakes: [
          "Folded forward instead of behind -> tuck that narrow top strip behind the head."
        ],
        image: "images/dog/step5.png"
      }
    ]
  },

  "heart": {
    name: "❤️ Heart (8 steps)",
    context: "Square paper, white side up, turned like a diamond. Coloured side is on the back.",
    steps: [
      {
        title: "Fold top corner to centre",
        instruction: "Start with a white diamond and fold the top corner down to the centre.",
        looks_like: "White diamond with a flat top edge and a small coloured triangle pointing down into the centre.",
        mistakes: [
          "Folded all the way to the bottom -> unfold and stop halfway at the centre."
        ],
        image: "images/heart/step1.png"
      },
      {
        title: "Fold bottom corner to top edge",
        instruction: "Fold the bottom corner all the way up so its tip touches the flat top edge.",
        looks_like: "Wide trapezoid with a flat bottom edge, coloured triangle pointing up in the middle touching the top edge, and white triangles on the sides.",
        mistakes: [
          "Stopped at the centre -> bring the bottom tip all the way up to the flat top edge."
        ],
        image: "images/heart/step2.png"
      },
      {
        title: "Fold lower left edge to centre",
        instruction: "Fold the lower left half up diagonally so its bottom edge meets the vertical centre line.",
        looks_like: "Left half folded up at 45° forming the left coloured lobe; right side still flat with white showing.",
        mistakes: [
          "Folded horizontally -> fold diagonally up so the bottom edge lines up with the vertical centre."
        ],
        image: "images/heart/step3.png"
      },
      {
        title: "Fold lower right edge to centre",
        instruction: "Fold the lower right half up diagonally to meet the vertical centre line.",
        looks_like: "Sharp coloured heart shape with two pointed peaks at the top, a centre seam down the middle, and a bottom point.",
        mistakes: [
          "Gap in the middle -> line the right edge snugly against the centre seam."
        ],
        image: "images/heart/step4.png"
      },
      {
        title: "Turn over",
        instruction: "Flip the whole heart over to the smooth side.",
        looks_like: "Smooth heart silhouette pointing down, coloured body with two small white/sharp peaks at the top.",
        mistakes: [
          "Flipped upside down -> turn it left-to-right so the two peaks stay at the top."
        ],
        image: "images/heart/step5.png"
      },
      {
        title: "Fold both top points behind",
        instruction: "Fold the two sharp top points slightly behind to round the top of the heart.",
        looks_like: "Heart with flattened/rounded top lobes; left and right side points are still sharp.",
        mistakes: [
          "Folded forward -> tuck both tiny top points behind."
        ],
        image: "images/heart/step6.png"
      },
      {
        title: "Fold left side point behind",
        instruction: "Fold the sharp left side point slightly behind.",
        looks_like: "Heart with a blunted/rounded left side and a still-sharp right side corner.",
        mistakes: [
          "Folded too much -> tuck only a tiny corner tip behind."
        ],
        image: "images/heart/step7.png"
      },
      {
        title: "Fold right side point behind",
        instruction: "Fold the sharp right side point slightly behind to match the left side.",
        looks_like: "Finished symmetric flat heart with rounded top lobes, blunted sides, and a clean bottom point.",
        mistakes: [
          "Folded forward -> tuck the tiny right corner behind."
        ],
        image: "images/heart/step8.png"
      }
    ]
  },

  "whale": {
    name: "🐋 Whale (6 steps)",
    context: "Square paper, white side up, turned like a diamond. Coloured side is on the back.",
    steps: [
      {
        title: "Crease horizontally and unfold",
        instruction: "Start with a white diamond, fold top corner to bottom corner, then unfold to leave a horizontal crease.",
        looks_like: "A flat white diamond with a visible horizontal crease running left-to-right across the middle.",
        mistakes: [
          "Left folded as a triangle -> unfold it back into a flat white diamond.",
          "Creased vertically -> rotate 90° so the crease runs left-to-right."
        ],
        image: "images/whale/step1.png"
      },
      {
        title: "Fold upper left edge to centre",
        instruction: "Fold the upper left edge down so it meets the horizontal centre crease.",
        looks_like: "White diamond with a coloured triangular flap folded down along the top-left half to the centre line.",
        mistakes: [
          "Folded the right side -> fold the upper-left edge down to the horizontal centre line."
        ],
        image: "images/whale/step2.png"
      },
      {
        title: "Fold lower left edge to centre",
        instruction: "Fold the lower left edge up to the horizontal centre crease to form a sideways kite.",
        looks_like: "Sideways kite pointing left: long coloured pointed body on the left with a horizontal centre seam, and a blunt white triangle on the right.",
        mistakes: [
          "Flaps overlap -> line both edges cleanly along the centre crease."
        ],
        image: "images/whale/step3.png"
      },
      {
        title: "Fold blunt right point in for head",
        instruction: "Fold the blunt white right corner inward to the left for the whale's head.",
        looks_like: "Pointed coloured kite on the left with a small coloured triangle folded inward on the right, making a flat blunt head.",
        mistakes: [
          "Folded the sharp left tip -> unfold and fold the short blunt right corner inward."
        ],
        image: "images/whale/step4.png"
      },
      {
        title: "Fold bottom half behind",
        instruction: "Fold the whole shape in half along the horizontal centre line, tucking the bottom half behind.",
        looks_like: "Long low whale profile: straight flat belly on the bottom, pointed tail on the left, blunt head on the right.",
        mistakes: [
          "Folded forward -> fold the bottom half behind so the coloured side stays outside."
        ],
        image: "images/whale/step5.png"
      },
      {
        title: "Fold pointed end up for tail",
        instruction: "Fold the narrow pointed left end upward at an angle for the whale's raised tail.",
        looks_like: "Finished whale: flat belly, blunt head on the right, and pointed tail angled upward on the left.",
        mistakes: [
          "Folded the head end -> fold the thin pointed left tip upward."
        ],
        image: "images/whale/step6.png"
      }
    ]
  },

  "origami-cup": {
    name: "🥤 Paper cup (7 steps)",
    context: "Square paper, coloured on one side and white on the other.",
    steps: [
      { title: "Start position",
        instruction: "Place the square flat, white side up, turned like a diamond.",
        looks_like: "One flat square, white side up, rotated 45° so a corner points at the camera bottom. No folds.",
        mistakes: ["Coloured side up -> flip it over.", "Square sits straight -> rotate it into a diamond."] },
      { title: "Fold into a triangle",
        instruction: "Fold the bottom corner up to the top corner and crease.",
        looks_like: "Triangle, long folded edge at the bottom, point at the top, coloured side outside.",
        mistakes: ["Rectangle -> folded edge to edge; unfold and fold corner to corner."] },
      { title: "Right corner across",
        instruction: "Fold the right corner across to touch the left edge, flap top level.",
        looks_like: "Right corner folded across; its tip touches the left edge and the flap's top edge is horizontal.",
        mistakes: ["Flap tilted -> adjust so its top edge is level."] },
      { title: "Left corner across",
        instruction: "Fold the left corner across to touch the right edge, on top.",
        looks_like: "Both side corners folded across and overlapping; two flaps still point up at the top.",
        mistakes: ["Folded behind -> fold it toward you, on top."] },
      { title: "Front flap down",
        instruction: "Fold only the FRONT top flap down toward you.",
        looks_like: "One top flap folded down over the front; one flap still sticks up behind.",
        mistakes: ["Both flaps folded together -> unfold, fold only the front layer."] },
      { title: "Flip, back flap down",
        instruction: "Flip it over and fold the last top flap down.",
        looks_like: "Flat cup shape with a straight top edge, nothing sticking up.",
        mistakes: ["A flap still sticks up -> flip over and fold it down."] },
      { title: "Open the cup",
        instruction: "Squeeze the sides gently so the top pops open.",
        looks_like: "A 3D cup with an open mouth at the top.",
        mistakes: ["Opening a side pocket -> open at the straight top edge."] }
    ]
  }
};
