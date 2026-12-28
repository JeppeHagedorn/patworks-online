# Options that mean the same everywhere

A row here describes the option of this name in every entry whose own table leaves it out.

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| axis | Axis values, if the data carry none | axis units | none | leave out |
| colorMode | What the values of colorBy are: "continuous", numbers or times on a scale, also where they are few whole numbers, such as designed levels; "categorical", groups, each value one. Without it the figure tells by the values | | none | "continuous" with designed levels |
| onProgress | A function of yours that is told how far it is | | none | leave out |
| positionUnits | How places and widths along the axis are read: "axis" in its units, "index" in points, places from 0. "auto" takes the units when there is an axis | | | leave out; "index" to think in points |
| prefixFeatureNames | Puts the name of the branch before the name of each column | | true | true |
| seed | Start of the random numbers: the same number gives the same result | | 2300 | leave out; another number shows how much chance matters |
| subtitle | A line of your own under the title, in place of what the data say of themselves | | none | leave out |
| title | The heading of the figure, in place of its own | | none | leave out |
