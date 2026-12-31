# Credits and licenses

Open Quiz's original software and nine practice questions are offered under the [Zero-Clause BSD license](LICENSE). The dependency lock describes separate third-party software distributed under its own terms.

The Open Quiz name and logo, including the hand drawing and its animations, are not covered by that license. Please don't use them for your own version of the software.

The six standards and five relationships in examples/standards.json use a selection from the [Learning Commons Knowledge Graph](https://docs.learningcommons.org/knowledge-graph/) release v1.18.0, available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). We selected a small subgraph, summarized the statements and changed the representation of the links. The file preserves provider attribution and source links. The math coherence map comes from Student Achievement Partners. The earlier research also references components from Achievement Network. The companion file examples/components.json includes fourteen Learning Components, seventeen selected active supports relationships and unchanged descriptions from the same release. Learning Commons received these components from Achievement Network under CC BY 4.0. See the [Learning Components schema](https://docs.learningcommons.org/knowledge-graph/datasets/learning-components/schema). Private state assessment content is excluded.

Separately supplied question packs and linked question banks have their own terms. This repository excludes original state-test snapshots and their answer keys.

Standard codes, IDs and descriptions for verified matches use the Learning Commons Knowledge Graph v1.18.0 under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The source standards include [New York State Education Department mathematics standards](http://www.nysed.gov/common/nysed/files/programs/curriculum-instruction/nys-next-generation-mathematics-p-12-standards.pdf) and [Common Core Mathematics standards from Common Good Learning Tools](https://corestandards.org/wp-content/uploads/2023/09/Math_Standards1.pdf). The app selects a subset and normalizes source codes. The standards endpoint preserves provider attribution for each match. Reporting groups and missing labels have separate local identifiers.

The field inventory in docs/ceds-profile.json identifies selected definitions and codes from [CEDS IDS v14](https://github.com/CEDStandards/CEDS-IDS/releases/tag/v14.0.0.0), covered by the [Apache License 2.0](docs/CEDS-LICENSE.txt). It is a filtered reference, with local mapping notes. The SQL and application code are independent implementations.

### State mathematics frameworks

The optional mathematics catalog in `school-ts/src/math-standards.json` contains
a subset of the [Learning Commons Knowledge Graph](https://docs.learningcommons.org/knowledge-graph/datasets/standards/us-academic-standards)
v1.18.0, made available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
This data retains its own license. Open Quiz selects current state mathematics
standards, follows framework membership and repackages the source records by
jurisdiction. The file includes each framework's attribution and license and the
individual statements retain their provider credits, source links and licenses.
The state selection screen displays the framework attribution. The standards API
returns the individual credits. The catalog contains no assessment questions.
