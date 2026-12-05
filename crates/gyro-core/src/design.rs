//! `gyro.design.v1`: a retained scene that Canvas edits with small ops.
//!
//! A design document is the authoring half of Canvas. The model sends batched
//! ops against stable node ids; the store commits one revision; the pane paints
//! the result. Rendering lives with the pane, so this module only owns the
//! document: validation, op semantics, and the bounded readout.
use anyhow::{anyhow, bail, ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashSet};

pub const DESIGN_SCHEMA_V1: &str = "gyro.design.v1";
pub const MAX_DESIGN_NODES: usize = 400;
pub const MAX_DESIGN_OPS: usize = 200;
pub const MAX_DESIGN_TEXT_CHARS: usize = 4_000;
pub const MAX_DESIGN_NAME_CHARS: usize = 120;
pub const MAX_DESIGN_THEME_TOKENS: usize = 64;
pub const MAX_DESIGN_COMPONENTS: usize = 48;
pub const MAX_DESIGN_DEPTH: usize = 24;
pub const MAX_CHANGED_NODES: usize = 60;

/// A read is input tokens on the next provider call, so it is bounded like any
/// other reply: 6 KB by default, 24 KB on request. The scene can be 256 KB, and
/// a model reading all of it every turn is how a design session gets expensive.
pub const READ_BUDGET_BYTES: usize = 6_000;
pub const READ_BUDGET_CEILING: usize = 24_000;
/// Text per node in the tree view. The tree names nodes and shows what they say;
/// it is not a way to re-send a paragraph the model already wrote.
const TREE_TEXT_CHARS: usize = 80;

/// How much scene a read sends back.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum DesignView {
    /// `id:type` strings, about four tokens a node: enough to aim an op.
    Ids,
    /// The nested tree with text and component names. The default.
    #[default]
    Tree,
    /// Every field `set` accepts, for the nodes that were asked for.
    Full,
}

impl DesignView {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "tree" | "compact" => Some(Self::Tree),
            "ids" | "id" => Some(Self::Ids),
            "full" => Some(Self::Full),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ids => "ids",
            Self::Tree => "tree",
            Self::Full => "full",
        }
    }
}

const SET_PROPS: &[&str] = &[
    "name",
    "text",
    "parent",
    "visible",
    "layout",
    "size",
    "style",
    "font",
    "component",
    "overrides",
];

fn design_schema() -> String {
    DESIGN_SCHEMA_V1.to_string()
}

fn default_canvas_width() -> f64 {
    1200.0
}

fn default_canvas_height() -> f64 {
    800.0
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DesignNodeKind {
    Frame,
    Text,
    Rect,
    Instance,
}

impl DesignNodeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Frame => "frame",
            Self::Text => "text",
            Self::Rect => "rect",
            Self::Instance => "instance",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ColorScheme {
    #[default]
    Light,
    Dark,
}

impl ColorScheme {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FlowDirection {
    Col,
    Row,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeAlign {
    Start,
    Center,
    End,
    Stretch,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

/// A length is either CSS-free pixels or one of the layout keywords the pane
/// understands. `fill` grows to the parent, `hug` shrinks to the content.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Dimension {
    Px(f64),
    Keyword(String),
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignLayout {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dir: Option<FlowDirection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gap: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pad: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pad_x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pad_y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<NodeAlign>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub justify: Option<NodeAlign>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrap: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grow: Option<bool>,
}

impl DesignLayout {
    fn merge(&mut self, raw: &Value) -> Result<Vec<String>> {
        let patch = raw
            .as_object()
            .ok_or_else(|| anyhow!("layout must be an object"))?;
        let mut changed = Vec::new();
        for (key, value) in patch {
            match key.as_str() {
                "dir" => {
                    self.dir = Some(
                        serde_json::from_value(value.clone())
                            .map_err(|_| anyhow!("layout.dir must be col or row"))?,
                    );
                }
                "gap" => self.gap = Some(length(value, "layout.gap", 0.0, 2_000.0)?),
                "pad" => self.pad = Some(length(value, "layout.pad", 0.0, 2_000.0)?),
                "padX" => self.pad_x = Some(length(value, "layout.padX", 0.0, 2_000.0)?),
                "padY" => self.pad_y = Some(length(value, "layout.padY", 0.0, 2_000.0)?),
                "align" => {
                    self.align = Some(serde_json::from_value(value.clone()).map_err(|_| {
                        anyhow!("layout.align must be start, center, end, or stretch")
                    })?);
                }
                "justify" => {
                    self.justify = Some(serde_json::from_value(value.clone()).map_err(|_| {
                        anyhow!("layout.justify must be start, center, end, or stretch")
                    })?);
                }
                "wrap" => {
                    self.wrap = Some(
                        value
                            .as_bool()
                            .ok_or_else(|| anyhow!("layout.wrap must be true or false"))?,
                    );
                }
                "grow" => {
                    self.grow = Some(
                        value
                            .as_bool()
                            .ok_or_else(|| anyhow!("layout.grow must be true or false"))?,
                    );
                }
                other => bail!(
                    "layout.{other} is not a layout property; use {}",
                    "dir, gap, pad, padX, padY, align, justify, wrap, or grow"
                ),
            }
            changed.push(format!("layout.{key}"));
        }
        Ok(changed)
    }

    fn validate(&self) -> Result<()> {
        for value in [self.gap, self.pad, self.pad_x, self.pad_y]
            .into_iter()
            .flatten()
        {
            ensure!(
                value.is_finite() && (0.0..=2_000.0).contains(&value),
                "layout spacing must be between 0 and 2000"
            );
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSize {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub w: Option<Dimension>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h: Option<Dimension>,
}

impl DesignSize {
    fn merge(&mut self, raw: &Value) -> Result<Vec<String>> {
        let patch = raw
            .as_object()
            .ok_or_else(|| anyhow!("size must be an object"))?;
        let mut changed = Vec::new();
        for (key, value) in patch {
            match key.as_str() {
                "w" => self.w = Some(dimension(value, "size.w")?),
                "h" => self.h = Some(dimension(value, "size.h")?),
                other => bail!("size.{other} is not a size property; use w or h"),
            }
            changed.push(format!("size.{key}"));
        }
        Ok(changed)
    }

    fn validate(&self) -> Result<()> {
        for (label, value) in [("w", &self.w), ("h", &self.h)] {
            if let Some(dimension) = value {
                validate_dimension(dimension, label)?;
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignStyle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke_width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadow: Option<String>,
}

impl DesignStyle {
    fn merge(&mut self, raw: &Value) -> Result<Vec<String>> {
        let patch = raw
            .as_object()
            .ok_or_else(|| anyhow!("style must be an object"))?;
        let mut changed = Vec::new();
        for (key, value) in patch {
            match key.as_str() {
                "fill" => self.fill = Some(style_value(value, "style.fill")?),
                "stroke" => self.stroke = Some(style_value(value, "style.stroke")?),
                "strokeWidth" => {
                    self.stroke_width = Some(length(value, "style.strokeWidth", 0.0, 200.0)?)
                }
                "radius" => self.radius = Some(length(value, "style.radius", 0.0, 2_000.0)?),
                "opacity" => self.opacity = Some(length(value, "style.opacity", 0.0, 1.0)?),
                "shadow" => self.shadow = Some(style_value(value, "style.shadow")?),
                other => bail!(
                    "style.{other} is not a style property; use fill, stroke, strokeWidth, radius, opacity, or shadow"
                ),
            }
            changed.push(format!("style.{key}"));
        }
        Ok(changed)
    }

    fn validate(&self) -> Result<()> {
        for (label, value) in [("fill", &self.fill), ("stroke", &self.stroke)] {
            if let Some(value) = value {
                validate_style_value(value, label)?;
            }
        }
        if let Some(value) = &self.shadow {
            validate_style_value(value, "shadow")?;
        }
        if let Some(value) = self.opacity {
            ensure!(
                value.is_finite() && (0.0..=1.0).contains(&value),
                "style.opacity must be between 0 and 1"
            );
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignFont {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<TextAlign>,
}

impl DesignFont {
    fn merge(&mut self, raw: &Value) -> Result<Vec<String>> {
        let patch = raw
            .as_object()
            .ok_or_else(|| anyhow!("font must be an object"))?;
        let mut changed = Vec::new();
        for (key, value) in patch {
            match key.as_str() {
                "size" => self.size = Some(length(value, "font.size", 1.0, 400.0)?),
                "weight" => self.weight = Some(length(value, "font.weight", 100.0, 900.0)?),
                "color" => self.color = Some(style_value(value, "font.color")?),
                "lineHeight" => {
                    self.line_height = Some(length(value, "font.lineHeight", 0.5, 4.0)?)
                }
                "letterSpacing" => {
                    self.letter_spacing = Some(length(value, "font.letterSpacing", -50.0, 50.0)?)
                }
                "align" => {
                    self.align = Some(
                        serde_json::from_value(value.clone())
                            .map_err(|_| anyhow!("font.align must be left, center, or right"))?,
                    );
                }
                other => bail!(
                    "font.{other} is not a font property; use size, weight, color, lineHeight, letterSpacing, or align"
                ),
            }
            changed.push(format!("font.{key}"));
        }
        Ok(changed)
    }

    fn validate(&self) -> Result<()> {
        if let Some(value) = &self.color {
            validate_style_value(value, "font.color")?;
        }
        for (label, value, min, max) in [
            ("font.size", self.size, 1.0, 400.0),
            ("font.weight", self.weight, 100.0, 900.0),
            ("font.lineHeight", self.line_height, 0.5, 4.0),
            ("font.letterSpacing", self.letter_spacing, -50.0, 50.0),
        ] {
            if let Some(value) = value {
                ensure!(
                    value.is_finite() && (min..=max).contains(&value),
                    "{label} must be between {min} and {max}"
                );
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignNode {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: DesignNodeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<DesignLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<DesignSize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<DesignStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<DesignFont>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub overrides: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible: Option<bool>,
}

impl DesignNode {
    fn new_add(op: &AddOp) -> Self {
        Self {
            id: op.id.clone(),
            kind: op.kind,
            parent: op.parent.clone(),
            name: op.name.clone(),
            text: op.text.clone(),
            layout: op.layout.clone(),
            size: op.size.clone(),
            style: op.style.clone(),
            font: op.font.clone(),
            component: op.component.clone(),
            overrides: op.overrides.clone(),
            visible: op.visible,
        }
    }

    fn validate(&self) -> Result<()> {
        validate_node_id(&self.id)?;
        if let Some(name) = &self.name {
            ensure!(
                name.chars().count() <= MAX_DESIGN_NAME_CHARS,
                "node name is too long"
            );
        }
        if let Some(text) = &self.text {
            ensure!(
                text.chars().count() <= MAX_DESIGN_TEXT_CHARS,
                "node text is too long (max {MAX_DESIGN_TEXT_CHARS} characters)"
            );
            ensure!(
                !text.contains('\0'),
                "node text contains a control character"
            );
        }
        if self.kind == DesignNodeKind::Text {
            ensure!(
                self.text
                    .as_deref()
                    .map(str::trim)
                    .is_some_and(|text| !text.is_empty()),
                "text node {} needs non-empty text",
                self.id
            );
        }
        if let Some(layout) = &self.layout {
            layout.validate()?;
        }
        if let Some(size) = &self.size {
            size.validate()?;
        }
        if let Some(style) = &self.style {
            style.validate()?;
        }
        if let Some(font) = &self.font {
            font.validate()?;
        }
        if let Some(component) = &self.component {
            validate_component_name(component)?;
            ensure!(
                self.kind == DesignNodeKind::Instance,
                "node {} sets component but is not an instance",
                self.id
            );
        }
        for (key, value) in &self.overrides {
            ensure!(
                key == "text",
                "override {key:?} on {} is not supported; instances override text",
                self.id
            );
            ensure!(
                value.chars().count() <= MAX_DESIGN_TEXT_CHARS,
                "override text is too long"
            );
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignDoc {
    #[serde(default = "design_schema")]
    pub schema: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_canvas_width")]
    pub width: f64,
    #[serde(default = "default_canvas_height")]
    pub height: f64,
    #[serde(default)]
    pub color_scheme: ColorScheme,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub theme: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub components: BTreeMap<String, DesignNode>,
    #[serde(default)]
    pub nodes: Vec<DesignNode>,
}

impl DesignDoc {
    pub fn empty(name: impl Into<String>) -> Self {
        Self {
            schema: DESIGN_SCHEMA_V1.to_string(),
            name: name.into(),
            width: default_canvas_width(),
            height: default_canvas_height(),
            color_scheme: ColorScheme::Light,
            theme: BTreeMap::new(),
            components: BTreeMap::new(),
            nodes: Vec::new(),
        }
    }

    pub fn parse(content: &str) -> Result<Self> {
        ensure!(!content.trim().is_empty(), "design document is empty");
        let doc: Self = serde_json::from_str(content)
            .map_err(|error| anyhow!("design document is not valid JSON: {error}"))?;
        ensure!(
            doc.schema == DESIGN_SCHEMA_V1,
            "design document schema must be {DESIGN_SCHEMA_V1} (got {:?})",
            doc.schema
        );
        doc.validate()?;
        Ok(doc)
    }

    pub fn to_json(&self) -> Result<String> {
        self.validate()?;
        serde_json::to_string(self).map_err(Into::into)
    }

    pub fn node(&self, id: &str) -> Option<&DesignNode> {
        self.nodes.iter().find(|node| node.id == id)
    }

    fn node_index(&self, id: &str) -> Option<usize> {
        self.nodes.iter().position(|node| node.id == id)
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.width.is_finite() && (64.0..=10_000.0).contains(&self.width),
            "design width must be between 64 and 10000"
        );
        ensure!(
            self.height.is_finite() && (64.0..=10_000.0).contains(&self.height),
            "design height must be between 64 and 10000"
        );
        ensure!(
            self.name.chars().count() <= MAX_DESIGN_NAME_CHARS,
            "design name is too long"
        );
        ensure!(
            self.nodes.len() <= MAX_DESIGN_NODES,
            "design has {} nodes; the limit is {MAX_DESIGN_NODES}",
            self.nodes.len()
        );
        ensure!(
            self.theme.len() <= MAX_DESIGN_THEME_TOKENS,
            "design has {} theme tokens; the limit is {MAX_DESIGN_THEME_TOKENS}",
            self.theme.len()
        );
        for (key, value) in &self.theme {
            validate_theme_token(key, value)?;
        }
        ensure!(
            self.components.len() <= MAX_DESIGN_COMPONENTS,
            "design has {} components; the limit is {MAX_DESIGN_COMPONENTS}",
            self.components.len()
        );
        for (name, master) in &self.components {
            validate_component_name(name)?;
            ensure!(
                master.kind != DesignNodeKind::Instance,
                "component {name:?} cannot be an instance"
            );
            master.validate()?;
        }

        let mut seen = HashSet::new();
        for node in &self.nodes {
            node.validate()?;
            ensure!(
                seen.insert(node.id.as_str()),
                "design repeats node id {:?}",
                node.id
            );
        }
        for node in &self.nodes {
            if let Some(parent) = &node.parent {
                ensure!(
                    parent != &node.id,
                    "node {} cannot be its own parent",
                    node.id
                );
                ensure!(
                    self.node(parent).is_some(),
                    "node {} names missing parent {parent:?}",
                    node.id
                );
            }
            if let Some(component) = &node.component {
                ensure!(
                    self.components.contains_key(component),
                    "instance {} names missing component {component:?}",
                    node.id
                );
            }
        }
        for node in &self.nodes {
            let mut chain = BTreeSet::new();
            let mut current = node.parent.as_deref();
            while let Some(parent) = current {
                ensure!(
                    chain.insert(parent),
                    "design nodes form a cycle through {parent:?}"
                );
                current = self.node(parent).and_then(|node| node.parent.as_deref());
            }
            ensure!(
                chain.len() < MAX_DESIGN_DEPTH,
                "design nesting is deeper than {MAX_DESIGN_DEPTH}"
            );
        }
        Ok(())
    }

    pub fn apply_ops(&self, ops: &[DesignOp]) -> Result<(Self, AppliedOps)> {
        ensure!(!ops.is_empty(), "ops must contain at least one operation");
        ensure!(
            ops.len() <= MAX_DESIGN_OPS,
            "ops has {} operations; the limit is {MAX_DESIGN_OPS}",
            ops.len()
        );
        let mut next = self.clone();
        let mut changed = ChangedSink::default();
        for op in ops {
            next.apply_one(op, &mut changed)?;
            ensure!(
                next.nodes.len() <= MAX_DESIGN_NODES,
                "design has {} nodes; the limit is {MAX_DESIGN_NODES}",
                next.nodes.len()
            );
        }
        next.validate()?;
        Ok((
            next,
            AppliedOps {
                changed: changed.into_vec(),
            },
        ))
    }

    /// Add a node and, in the same op, its children.
    ///
    /// Building a page one flat op per node repeats `"parent":"hero"` and the op
    /// wrapper on every line. Nesting writes the tree once, which is both
    /// cheaper to emit and a better match for what a read sends back.
    fn add_subtree(&mut self, op: &AddOp, changed: &mut ChangedSink) -> Result<()> {
        validate_node_id(&op.id)?;
        ensure!(
            self.node_index(&op.id).is_none(),
            "node {} already exists; use set to change it",
            op.id
        );
        ensure!(
            self.nodes.len() < MAX_DESIGN_NODES,
            "design has {} nodes; the limit is {MAX_DESIGN_NODES}",
            self.nodes.len()
        );
        if let Some(parent) = &op.parent {
            ensure!(
                self.node_index(parent).is_some(),
                "add {} names missing parent {parent:?}; add parents first",
                op.id
            );
        }
        let node = DesignNode::new_add(op);
        node.validate()?;
        let props = add_props(op);
        self.nodes.push(node);
        changed.added(&op.id, props);
        for child in &op.children {
            ensure!(
                op.kind != DesignNodeKind::Instance,
                "instance {} cannot hold children; override the component instead",
                op.id
            );
            let mut child = child.clone();
            if child.parent.is_none() {
                child.parent = Some(op.id.clone());
            }
            self.add_subtree(&child, changed)?;
        }
        Ok(())
    }

    fn apply_one(&mut self, op: &DesignOp, changed: &mut ChangedSink) -> Result<()> {
        match op {
            DesignOp::Add(op) => self.add_subtree(op, changed)?,
            DesignOp::Set(op) => {
                let index = self
                    .node_index(&op.id)
                    .ok_or_else(|| anyhow!("no node {:?}; read the canvas first", op.id))?;
                let props = op.merged()?;
                ensure!(
                    !props.is_empty(),
                    "set {} needs at least one property",
                    op.id
                );
                let mut touched = Vec::new();
                // Reparenting is checked before the node is borrowed mutably.
                let next_parent = match props.get("parent") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(Value::String(parent)) => Some(Some(parent.clone())),
                    Some(_) => bail!("parent must be a node id or null"),
                };
                if let Some(Some(parent)) = &next_parent {
                    ensure!(parent != &op.id, "node {} cannot be its own parent", op.id);
                    ensure!(
                        self.node_index(parent).is_some(),
                        "missing parent {parent:?}"
                    );
                    ensure!(
                        !self.is_descendant(parent, &op.id),
                        "moving {} under its own child {parent} would create a cycle",
                        op.id
                    );
                }
                for (key, value) in &props {
                    let key = key.as_str();
                    ensure!(
                        SET_PROPS.contains(&key),
                        "{key} is not settable; use {}",
                        SET_PROPS.join(", ")
                    );
                    let node = &mut self.nodes[index];
                    match key {
                        "name" => {
                            node.name = Some(
                                value
                                    .as_str()
                                    .ok_or_else(|| anyhow!("name must be text"))?
                                    .to_string(),
                            )
                        }
                        "text" => {
                            node.text = Some(
                                value
                                    .as_str()
                                    .ok_or_else(|| anyhow!("text must be text"))?
                                    .to_string(),
                            )
                        }
                        "parent" => {
                            // Validated before the node was borrowed.
                            node.parent = next_parent.clone().expect("parent validated");
                        }
                        "visible" => {
                            node.visible = Some(
                                value
                                    .as_bool()
                                    .ok_or_else(|| anyhow!("visible must be true or false"))?,
                            )
                        }
                        "layout" => {
                            let layout = node.layout.get_or_insert_with(Default::default);
                            touched.extend(layout.merge(value)?);
                            continue;
                        }
                        "size" => {
                            let size = node.size.get_or_insert_with(Default::default);
                            touched.extend(size.merge(value)?);
                            continue;
                        }
                        "style" => {
                            let style = node.style.get_or_insert_with(Default::default);
                            touched.extend(style.merge(value)?);
                            continue;
                        }
                        "font" => {
                            let font = node.font.get_or_insert_with(Default::default);
                            touched.extend(font.merge(value)?);
                            continue;
                        }
                        "component" => {
                            node.component = Some(
                                value
                                    .as_str()
                                    .ok_or_else(|| anyhow!("component must be a name"))?
                                    .to_string(),
                            )
                        }
                        "overrides" => {
                            let overrides = value
                                .as_object()
                                .ok_or_else(|| anyhow!("overrides must be an object"))?;
                            for (name, value) in overrides {
                                let value = value
                                    .as_str()
                                    .ok_or_else(|| anyhow!("override {name} must be text"))?;
                                node.overrides.insert(name.clone(), value.to_string());
                            }
                        }
                        _ => unreachable!("checked settable property"),
                    }
                    touched.push(key.to_string());
                }
                let node = &self.nodes[index];
                node.validate()?;
                changed.updated(&op.id, touched);
            }
            DesignOp::Remove(op) => {
                ensure!(
                    self.node_index(&op.id).is_some(),
                    "no node {:?} to remove",
                    op.id
                );
                let doomed = self.subtree(&op.id);
                let before = self.nodes.len();
                self.nodes.retain(|node| !doomed.contains(&node.id));
                ensure!(
                    self.nodes.len() < before,
                    "removing {} changed nothing",
                    op.id
                );
                for id in doomed {
                    changed.removed(&id);
                }
            }
            DesignOp::Move(op) => {
                let index = self
                    .node_index(&op.id)
                    .ok_or_else(|| anyhow!("no node {:?} to move", op.id))?;
                if let Some(parent) = &op.parent {
                    ensure!(parent != &op.id, "node {} cannot be its own parent", op.id);
                    ensure!(
                        self.node_index(parent).is_some(),
                        "missing parent {parent:?}"
                    );
                    ensure!(
                        !self.is_descendant(parent, &op.id),
                        "moving {} under its own child {parent} would create a cycle",
                        op.id
                    );
                }
                let mut node = self.nodes.remove(index);
                node.parent = op.parent.clone();
                let position = self.position_for(node.parent.as_deref(), op.index);
                if let Some(node_parent) = &node.parent {
                    ensure!(
                        self.node_index(node_parent).is_some(),
                        "missing parent {node_parent:?}"
                    );
                }
                self.nodes.insert(position, node);
                changed.updated(&op.id, vec!["parent".into()]);
            }
            DesignOp::Theme(op) => {
                if op.replace {
                    self.theme.clear();
                }
                for (key, value) in &op.tokens {
                    validate_theme_token(key, value)?;
                    self.theme.insert(key.clone(), value.clone());
                }
                ensure!(
                    self.theme.len() <= MAX_DESIGN_THEME_TOKENS,
                    "design has {} theme tokens; the limit is {MAX_DESIGN_THEME_TOKENS}",
                    self.theme.len()
                );
                changed.updated(
                    "__theme",
                    op.tokens.keys().map(|key| format!("theme.{key}")).collect(),
                );
            }
            DesignOp::Component(op) => {
                validate_component_name(&op.name)?;
                ensure!(
                    op.node.kind != DesignNodeKind::Instance,
                    "component {} cannot be an instance",
                    op.name
                );
                let mut master = op.node.clone();
                master.component = None;
                master.overrides.clear();
                master.validate()?;
                ensure!(
                    self.components.len() <= MAX_DESIGN_COMPONENTS,
                    "design has {} components; the limit is {MAX_DESIGN_COMPONENTS}",
                    self.components.len()
                );
                self.components.insert(op.name.clone(), master);
                changed.updated("__components", vec![format!("component.{}", op.name)]);
            }
            DesignOp::Doc(op) => {
                let mut touched = Vec::new();
                if let Some(name) = &op.name {
                    ensure!(
                        name.chars().count() <= MAX_DESIGN_NAME_CHARS,
                        "design name is too long"
                    );
                    self.name = name.clone();
                    touched.push("name".to_string());
                }
                if let Some(width) = op.width {
                    ensure!(
                        width.is_finite() && (64.0..=10_000.0).contains(&width),
                        "width must be between 64 and 10000"
                    );
                    self.width = width;
                    touched.push("width".to_string());
                }
                if let Some(height) = op.height {
                    ensure!(
                        height.is_finite() && (64.0..=10_000.0).contains(&height),
                        "height must be between 64 and 10000"
                    );
                    self.height = height;
                    touched.push("height".to_string());
                }
                if let Some(scheme) = op.color_scheme {
                    self.color_scheme = scheme;
                    touched.push("colorScheme".to_string());
                }
                ensure!(!touched.is_empty(), "doc op changed nothing");
                changed.updated("__doc", touched);
            }
        }
        Ok(())
    }

    fn subtree(&self, id: &str) -> BTreeSet<String> {
        let mut found = BTreeSet::new();
        let mut queue = vec![id.to_string()];
        while let Some(current) = queue.pop() {
            if !found.insert(current.clone()) {
                continue;
            }
            for node in &self.nodes {
                if node.parent.as_deref() == Some(current.as_str()) {
                    queue.push(node.id.clone());
                }
            }
        }
        found
    }

    fn is_descendant(&self, candidate: &str, root: &str) -> bool {
        let mut current = Some(candidate);
        let mut guard = 0;
        while let Some(id) = current {
            if id == root {
                return true;
            }
            guard += 1;
            if guard > MAX_DESIGN_NODES {
                return true;
            }
            current = self.node(id).and_then(|node| node.parent.as_deref());
        }
        false
    }

    fn position_for(&self, parent: Option<&str>, index: Option<usize>) -> usize {
        let siblings: Vec<usize> = self
            .nodes
            .iter()
            .enumerate()
            .filter(|(_, node)| node.parent.as_deref() == parent)
            .map(|(index, _)| index)
            .collect();
        if let Some(index) = index {
            if let Some(position) = siblings.get(index) {
                return *position;
            }
        }
        match siblings.last() {
            Some(position) => position + 1,
            None => match parent {
                Some(parent) => self
                    .nodes
                    .iter()
                    .position(|node| node.id == parent)
                    .map(|position| position + 1)
                    .unwrap_or(self.nodes.len()),
                None => self.nodes.len(),
            },
        }
    }

    /// A bounded read: the nodes that matter, at the detail that was asked for.
    ///
    /// The whole scene is rarely what the next op needs, and a read is input
    /// tokens on the following provider call. `only` keeps named nodes and their
    /// subtrees; `budget_bytes` bounds the `nodes` array, and anything that does
    /// not fit is reported as a count rather than silently dropped.
    pub fn snapshot_view(&self, view: DesignView, only: &[String], budget_bytes: usize) -> Value {
        let budget_bytes = budget_bytes.clamp(256, READ_BUDGET_CEILING);
        let (selected, missing) = self.selected(only);
        let rows = match view {
            DesignView::Ids => selected
                .iter()
                .map(|node| (json!(format!("{}:{}", node.id, node.kind.as_str())), 1))
                .collect::<Vec<_>>(),
            DesignView::Full => selected
                .iter()
                .filter_map(|node| serde_json::to_value(*node).ok())
                .map(|value| (value, 1))
                .collect(),
            DesignView::Tree => {
                let included: HashSet<&str> =
                    selected.iter().map(|node| node.id.as_str()).collect();
                selected
                    .iter()
                    .copied()
                    .filter(|node| {
                        node.parent
                            .as_deref()
                            .map(|parent| !included.contains(parent))
                            .unwrap_or(true)
                    })
                    .map(|root| self.tree_row(&selected, root))
                    .collect()
            }
        };

        let mut nodes = Vec::new();
        let mut used = 2;
        let mut omitted = 0;
        let mut closed = false;
        for (value, count) in rows {
            // Measured per row, so the budget holds without a second pass and
            // document order survives: once a row is too big, the rest waits.
            let size = serde_json::to_string(&value)
                .map(|text| text.len())
                .unwrap_or(0)
                + 1;
            if closed || used + size > budget_bytes {
                closed = true;
                omitted += count;
                continue;
            }
            used += size;
            nodes.push(value);
        }

        let mut data = json!({
            "schema": DESIGN_SCHEMA_V1,
            "view": view.as_str(),
            "name": self.name,
            "width": self.width,
            "height": self.height,
            "colorScheme": self.color_scheme.as_str(),
            "nodeCount": self.nodes.len(),
            "nodes": nodes,
        });
        if !self.theme.is_empty() {
            data["theme"] = json!(self.theme);
        }
        if !self.components.is_empty() {
            data["components"] = json!(self.components.keys().collect::<Vec<_>>());
        }
        if omitted > 0 {
            data["omitted"] = json!(omitted);
        }
        if !missing.is_empty() {
            data["missing"] = json!(missing);
        }
        data
    }

    /// Nodes named by `only` plus their subtrees; an empty slice means everything.
    fn selected<'a>(&'a self, only: &[String]) -> (Vec<&'a DesignNode>, Vec<String>) {
        if only.is_empty() {
            return (self.nodes.iter().collect(), Vec::new());
        }
        let mut included: HashSet<&str> = HashSet::new();
        let mut missing = Vec::new();
        for id in only {
            if self.node(id).is_none() {
                missing.push(id.clone());
                continue;
            }
            let mut stack = vec![id.as_str()];
            while let Some(current) = stack.pop() {
                if !included.insert(current) {
                    continue;
                }
                for child in self
                    .nodes
                    .iter()
                    .filter(|node| node.parent.as_deref() == Some(current))
                {
                    stack.push(child.id.as_str());
                }
            }
        }
        let selected = self
            .nodes
            .iter()
            .filter(|node| included.contains(node.id.as_str()))
            .collect();
        (selected, missing)
    }

    /// One nested tree row plus the number of nodes it accounts for.
    fn tree_row(&self, nodes: &[&DesignNode], node: &DesignNode) -> (Value, usize) {
        let mut entry = Map::new();
        entry.insert("id".into(), json!(node.id));
        entry.insert("type".into(), json!(node.kind.as_str()));
        if let Some(name) = &node.name {
            entry.insert("name".into(), json!(name));
        }
        if let Some(text) = &node.text {
            entry.insert("text".into(), json!(truncate(text, TREE_TEXT_CHARS)));
        }
        if let Some(component) = &node.component {
            entry.insert("component".into(), json!(component));
        }
        if node.visible == Some(false) {
            entry.insert("hidden".into(), json!(true));
        }
        let mut count = 1;
        let mut children = Vec::new();
        for child in nodes
            .iter()
            .copied()
            .filter(|child| child.parent.as_deref() == Some(node.id.as_str()))
        {
            let (value, size) = self.tree_row(nodes, child);
            count += size;
            children.push(value);
        }
        if !children.is_empty() {
            entry.insert("children".into(), Value::Array(children));
        }
        (Value::Object(entry), count)
    }

    pub fn describe(&self) -> String {
        let label = if self.name.trim().is_empty() {
            "Untitled design"
        } else {
            self.name.trim()
        };
        format!(
            "{label} · {} nodes · {} theme · canvas {}×{}",
            self.nodes.len(),
            self.color_scheme.as_str(),
            self.width.round() as i64,
            self.height.round() as i64
        )
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeAction {
    Added,
    Updated,
    Removed,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeChange {
    pub id: String,
    pub action: ChangeAction,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub props: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedOps {
    pub changed: Vec<NodeChange>,
}

#[derive(Default)]
struct ChangedSink {
    order: Vec<String>,
    entries: BTreeMap<String, NodeChange>,
}

impl ChangedSink {
    fn touch(&mut self, id: &str) -> &mut NodeChange {
        if !self.entries.contains_key(id) {
            self.order.push(id.to_string());
            self.entries.insert(
                id.to_string(),
                NodeChange {
                    id: id.to_string(),
                    action: ChangeAction::Updated,
                    props: Vec::new(),
                },
            );
        }
        // The key exists after the insert above.
        self.entries.get_mut(id).expect("changed entry")
    }

    fn added(&mut self, id: &str, props: Vec<String>) {
        let entry = self.touch(id);
        entry.action = ChangeAction::Added;
        entry.props = props;
    }

    fn updated(&mut self, id: &str, props: Vec<String>) {
        let entry = self.touch(id);
        if entry.action != ChangeAction::Added {
            entry.action = ChangeAction::Updated;
        }
        for prop in props {
            if !entry.props.contains(&prop) {
                entry.props.push(prop);
            }
        }
    }

    fn removed(&mut self, id: &str) {
        let entry = self.touch(id);
        entry.action = ChangeAction::Removed;
        entry.props.clear();
    }

    fn into_vec(mut self) -> Vec<NodeChange> {
        let mut changed = Vec::new();
        for id in std::mem::take(&mut self.order) {
            if let Some(entry) = self.entries.remove(&id) {
                changed.push(entry);
                if changed.len() >= MAX_CHANGED_NODES {
                    break;
                }
            }
        }
        changed
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct AddOp {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: DesignNodeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<DesignLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<DesignSize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<DesignStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<DesignFont>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub overrides: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible: Option<bool>,
    /// Children added with this node, in order. `parent` defaults to this id.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<AddOp>,
}

fn add_props(op: &AddOp) -> Vec<String> {
    let mut props = vec!["type".to_string()];
    for (present, name) in [
        (op.parent.is_some(), "parent"),
        (op.name.is_some(), "name"),
        (op.text.is_some(), "text"),
        (op.layout.is_some(), "layout"),
        (op.size.is_some(), "size"),
        (op.style.is_some(), "style"),
        (op.font.is_some(), "font"),
        (op.component.is_some(), "component"),
        (!op.overrides.is_empty(), "overrides"),
        (op.visible.is_some(), "visible"),
    ] {
        if present {
            props.push(name.to_string());
        }
    }
    props
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct SetOp {
    pub id: String,
    #[serde(default)]
    pub props: Map<String, Value>,
    #[serde(default, flatten)]
    pub fields: Map<String, Value>,
}

impl SetOp {
    /// Merge `props` and flattened fields into one map, rejecting duplicates.
    pub fn merged(&self) -> Result<Map<String, Value>> {
        let mut merged = self.props.clone();
        for (key, value) in &self.fields {
            ensure!(
                merged.insert(key.clone(), value.clone()).is_none(),
                "property {key} is set twice"
            );
        }
        Ok(merged)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RemoveOp {
    pub id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct MoveOp {
    pub id: String,
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default)]
    pub index: Option<usize>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ThemeOp {
    #[serde(default)]
    pub tokens: BTreeMap<String, String>,
    #[serde(default)]
    pub replace: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ComponentOp {
    pub name: String,
    pub node: DesignNode,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocOp {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_scheme: Option<ColorScheme>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum DesignOp {
    Add(AddOp),
    Set(SetOp),
    Remove(RemoveOp),
    Move(MoveOp),
    Theme(ThemeOp),
    Component(ComponentOp),
    Doc(DocOp),
}

pub fn parse_ops(value: &Value) -> Result<Vec<DesignOp>> {
    let array = value
        .as_array()
        .ok_or_else(|| anyhow!("ops must be an array of design operations"))?;
    ensure!(!array.is_empty(), "ops must contain at least one operation");
    ensure!(
        array.len() <= MAX_DESIGN_OPS,
        "ops has {} operations; the limit is {MAX_DESIGN_OPS}",
        array.len()
    );
    array
        .iter()
        .map(|op| {
            serde_json::from_value::<DesignOp>(op.clone())
                .map_err(|error| anyhow!("design op is invalid: {error}"))
        })
        .collect()
}

/// The properties that moved between two versions of one node, named the way
/// `set` names them, so a delta read can show the values a follow-up op needs.
fn changed_props(left: &DesignNode, right: &DesignNode) -> Vec<&'static str> {
    let mut props = Vec::new();
    for (moved, name) in [
        (left.kind != right.kind, "type"),
        (left.parent != right.parent, "parent"),
        (left.name != right.name, "name"),
        (left.text != right.text, "text"),
        (left.layout != right.layout, "layout"),
        (left.size != right.size, "size"),
        (left.style != right.style, "style"),
        (left.font != right.font, "font"),
        (left.component != right.component, "component"),
        (left.overrides != right.overrides, "overrides"),
        (left.visible != right.visible, "visible"),
    ] {
        if moved {
            props.push(name);
        }
    }
    props
}

/// The named properties of one node, as `set` would write them.
fn node_values(node: &DesignNode, props: &[&str]) -> Map<String, Value> {
    let mut values = Map::new();
    let Ok(Value::Object(all)) = serde_json::to_value(node) else {
        return values;
    };
    for prop in props {
        if let Some(value) = all.get(*prop) {
            values.insert((*prop).to_string(), value.clone());
        }
    }
    values
}

/// A delta read: what moved since the given revision, with the new values.
///
/// `diff_docs` names the properties, which still costs the model a read to learn
/// what they became. This carries the values, so the next op needs no readout of
/// the scene at all.
pub fn diff_values(before: &DesignDoc, after: &DesignDoc, limit: usize) -> Value {
    let limit = limit.clamp(1, MAX_CHANGED_NODES);
    let before_ids: BTreeSet<&str> = before.nodes.iter().map(|node| node.id.as_str()).collect();
    let after_ids: BTreeSet<&str> = after.nodes.iter().map(|node| node.id.as_str()).collect();
    let mut changed: Vec<Value> = Vec::new();
    let mut omitted = 0usize;
    for id in after_ids.difference(&before_ids) {
        let Some(node) = after.node(id) else { continue };
        if changed.len() >= limit {
            omitted += 1;
            continue;
        }
        changed.push(json!({
            "id": id,
            "action": ChangeAction::Added,
            "set": node_values(node, &["type", "parent", "name", "text", "component"]),
        }));
    }
    for id in before_ids.difference(&after_ids) {
        if changed.len() >= limit {
            omitted += 1;
            continue;
        }
        changed.push(json!({ "id": id, "action": ChangeAction::Removed }));
    }
    for id in before_ids.intersection(&after_ids) {
        let (Some(left), Some(right)) = (before.node(id), after.node(id)) else {
            continue;
        };
        let props = changed_props(left, right);
        if props.is_empty() {
            continue;
        }
        if changed.len() >= limit {
            omitted += 1;
            continue;
        }
        changed.push(json!({
            "id": id,
            "action": ChangeAction::Updated,
            "set": node_values(right, &props),
        }));
    }
    json!({
        "changed": changed,
        "omitted": omitted,
        "nodeCount": after.nodes.len(),
    })
}

/// Compare two documents without touching either one, so a read can report a
/// delta instead of the whole scene.
pub fn diff_docs(before: &DesignDoc, after: &DesignDoc) -> Vec<NodeChange> {
    let before_ids: BTreeSet<&str> = before.nodes.iter().map(|node| node.id.as_str()).collect();
    let after_ids: BTreeSet<&str> = after.nodes.iter().map(|node| node.id.as_str()).collect();
    let mut changed = Vec::new();
    for id in after_ids.difference(&before_ids) {
        changed.push(NodeChange {
            id: (*id).to_string(),
            action: ChangeAction::Added,
            props: Vec::new(),
        });
        if changed.len() >= MAX_CHANGED_NODES {
            return changed;
        }
    }
    for id in before_ids.difference(&after_ids) {
        changed.push(NodeChange {
            id: (*id).to_string(),
            action: ChangeAction::Removed,
            props: Vec::new(),
        });
        if changed.len() >= MAX_CHANGED_NODES {
            return changed;
        }
    }
    for id in before_ids.intersection(&after_ids) {
        let (Some(left), Some(right)) = (before.node(id), after.node(id)) else {
            continue;
        };
        let props = changed_props(left, right);
        if !props.is_empty() {
            changed.push(NodeChange {
                id: id.to_string(),
                action: ChangeAction::Updated,
                props: props.into_iter().map(str::to_string).collect(),
            });
            if changed.len() >= MAX_CHANGED_NODES {
                return changed;
            }
        }
    }
    if before.theme != after.theme {
        changed.push(NodeChange {
            id: "__theme".into(),
            action: ChangeAction::Updated,
            props: vec!["theme".into()],
        });
    }
    if before.color_scheme != after.color_scheme
        || before.width != after.width
        || before.height != after.height
        || before.name != after.name
    {
        changed.push(NodeChange {
            id: "__doc".into(),
            action: ChangeAction::Updated,
            props: vec!["doc".into()],
        });
    }
    changed.truncate(MAX_CHANGED_NODES);
    changed
}

fn truncate(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    let mut truncated: String = value.chars().take(max_chars).collect();
    truncated.push('…');
    truncated
}

fn length(value: &Value, label: &str, min: f64, max: f64) -> Result<f64> {
    let number = value
        .as_f64()
        .ok_or_else(|| anyhow!("{label} must be a number"))?;
    ensure!(
        number.is_finite() && (min..=max).contains(&number),
        "{label} must be between {min} and {max}"
    );
    Ok(number)
}

fn dimension(value: &Value, label: &str) -> Result<Dimension> {
    match value {
        Value::Number(_) => Ok(Dimension::Px(length(value, label, 1.0, 10_000.0)?)),
        Value::String(keyword) => {
            ensure!(
                matches!(keyword.as_str(), "fill" | "hug" | "fit"),
                "{label} must be pixels, fill, or hug"
            );
            Ok(Dimension::Keyword(keyword.clone()))
        }
        _ => bail!("{label} must be pixels, fill, or hug"),
    }
}

fn validate_dimension(dimension: &Dimension, label: &str) -> Result<()> {
    match dimension {
        Dimension::Px(value) => ensure!(
            value.is_finite() && (1.0..=10_000.0).contains(value),
            "{label} must be between 1 and 10000"
        ),
        Dimension::Keyword(keyword) => ensure!(
            matches!(keyword.as_str(), "fill" | "hug" | "fit"),
            "{label} must be pixels, fill, or hug"
        ),
    }
    Ok(())
}

fn style_value(value: &Value, label: &str) -> Result<String> {
    let value = value
        .as_str()
        .ok_or_else(|| anyhow!("{label} must be text"))?
        .trim()
        .to_string();
    validate_style_value(&value, label)?;
    Ok(value)
}

fn validate_style_value(value: &str, label: &str) -> Result<()> {
    ensure!(!value.is_empty(), "{label} must not be empty");
    ensure!(
        value.chars().count() <= 160,
        "{label} is too long; keep CSS values under 160 characters"
    );
    let lower = value.to_ascii_lowercase();
    for banned in [
        "url(",
        "javascript:",
        "expression(",
        "<",
        ">",
        "{",
        "}",
        ";",
    ] {
        ensure!(
            !lower.contains(banned),
            "{label} must not contain {banned:?}"
        );
    }
    ensure!(
        !value.chars().any(|c| c.is_control()),
        "{label} contains a control character"
    );
    Ok(())
}

fn validate_theme_token(key: &str, value: &str) -> Result<()> {
    ensure!(
        !key.is_empty()
            && key.len() <= 32
            && key
                .chars()
                .next()
                .is_some_and(|first| first.is_ascii_lowercase())
            && key.chars().all(|c| c.is_ascii_lowercase()
                || c.is_ascii_digit()
                || matches!(c, '-' | '.' | '_')),
        "theme token {key:?} must be a lowercase name like surface or accent-strong"
    );
    validate_style_value(value, &format!("theme.{key}"))
}

fn validate_node_id(id: &str) -> Result<()> {
    ensure!(
        !id.is_empty() && id.len() <= 64,
        "node id must be 1 to 64 characters"
    );
    ensure!(
        id.chars()
            .next()
            .is_some_and(|first| first.is_ascii_alphanumeric()),
        "node id {id:?} must start with a letter or digit"
    );
    ensure!(
        id.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':')),
        "node id {id:?} may use letters, digits, - _ . and :"
    );
    Ok(())
}

fn validate_component_name(name: &str) -> Result<()> {
    ensure!(
        !name.is_empty() && name.len() <= 64,
        "component name must be 1 to 64 characters"
    );
    ensure!(
        name.chars()
            .next()
            .is_some_and(|first| first.is_ascii_alphanumeric()),
        "component name {name:?} must start with a letter or digit"
    );
    ensure!(
        name.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '/' | '.')),
        "component name {name:?} may use letters, digits, - _ / and ."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hero_doc() -> DesignDoc {
        let ops = serde_json::json!([
            {
                "op": "add", "id": "hero", "type": "frame", "name": "Hero",
                "layout": { "dir": "col", "gap": 24, "pad": 64 }
            },
            {
                "op": "add", "id": "title", "type": "text", "parent": "hero",
                "text": "Ship faster",
                "font": { "size": 48, "weight": 700 }
            },
            {
                "op": "add", "id": "cta", "type": "instance", "parent": "hero",
                "component": "button/primary", "overrides": { "text": "Get started" }
            },
            {
                "op": "component", "name": "button/primary",
                "node": { "id": "master-button", "type": "rect", "layout": { "padX": 20, "padY": 12 } }
            },
            { "op": "doc", "colorScheme": "dark", "name": "Landing" },
            { "op": "theme", "tokens": { "surface": "#0b0c10", "ink": "#f5f6f8" } }
        ]);
        let ops = parse_ops(&ops).expect("ops parse");
        let (doc, applied) = DesignDoc::empty("Untitled")
            .apply_ops(&ops)
            .expect("ops apply");
        assert_eq!(applied.changed.len(), 6);
        doc
    }

    #[test]
    fn ops_build_a_scene_and_report_changes() {
        let doc = hero_doc();
        assert_eq!(doc.nodes.len(), 3);
        assert_eq!(doc.color_scheme, ColorScheme::Dark);
        assert_eq!(
            doc.theme.get("surface").map(String::as_str),
            Some("#0b0c10")
        );
        assert_eq!(doc.components.len(), 1);
        assert_eq!(
            doc.node("title").and_then(|node| node.text.as_deref()),
            Some("Ship faster")
        );
        assert!(doc.to_json().expect("json").contains("gyro.design.v1"));
    }

    #[test]
    fn set_merges_nested_style_without_dropping_other_keys() {
        let doc = hero_doc();
        let ops = parse_ops(&serde_json::json!([
            { "op": "set", "id": "title", "props": { "style": { "fill": "#111111" } } },
            { "op": "set", "id": "title", "style": { "radius": 8 }, "font": { "color": "$ink" } }
        ]))
        .expect("ops");
        let (next, applied) = doc.apply_ops(&ops).expect("apply");
        let title = next.node("title").expect("title");
        assert_eq!(
            title.style.as_ref().and_then(|style| style.fill.as_deref()),
            Some("#111111")
        );
        assert_eq!(
            title.style.as_ref().and_then(|style| style.radius),
            Some(8.0)
        );
        assert_eq!(
            title.font.as_ref().and_then(|font| font.color.as_deref()),
            Some("$ink")
        );
        let mut props = applied.changed[0].props.clone();
        props.sort();
        assert_eq!(props, vec!["font.color", "style.fill", "style.radius"]);
        assert_eq!(next.nodes.len(), 3);
    }

    #[test]
    fn unknown_properties_name_the_alternatives() {
        let doc = hero_doc();
        let ops = parse_ops(&serde_json::json!([
            { "op": "set", "id": "title", "props": { "colour": "#fff" } }
        ]))
        .expect("ops");
        let error = doc.apply_ops(&ops).expect_err("unknown property");
        assert!(error.to_string().contains("not settable"), "{error}");
    }

    #[test]
    fn remove_takes_the_subtree_with_it() {
        let doc = hero_doc();
        let ops = parse_ops(&serde_json::json!([
            { "op": "add", "id": "row", "type": "frame", "parent": "hero" },
            { "op": "add", "id": "row-label", "type": "text", "parent": "row", "text": "Row" }
        ]))
        .expect("ops");
        let (doc, _) = doc.apply_ops(&ops).expect("apply");
        let remove =
            parse_ops(&serde_json::json!([{ "op": "remove", "id": "hero" }])).expect("ops");
        let (next, applied) = doc.apply_ops(&remove).expect("remove");
        assert!(next.nodes.is_empty());
        assert_eq!(applied.changed.len(), 5);
        assert!(applied
            .changed
            .iter()
            .all(|change| change.action == ChangeAction::Removed));
    }

    #[test]
    fn moving_a_parent_under_its_child_is_refused() {
        let doc = hero_doc();
        let ops = parse_ops(&serde_json::json!([
            { "op": "move", "id": "hero", "parent": "title" }
        ]))
        .expect("ops");
        let error = doc.apply_ops(&ops).expect_err("cycle");
        assert!(error.to_string().contains("cycle"), "{error}");
        // The original document is untouched.
        assert_eq!(
            doc.node("hero").and_then(|node| node.parent.as_deref()),
            None
        );
    }

    #[test]
    fn text_nodes_require_text() {
        let doc = DesignDoc::empty("Empty");
        let ops = parse_ops(&serde_json::json!([
            { "op": "add", "id": "label", "type": "text" }
        ]))
        .expect("ops");
        let error = doc.apply_ops(&ops).expect_err("text");
        assert!(
            error.to_string().contains("needs non-empty text"),
            "{error}"
        );
    }

    #[test]
    fn style_values_cannot_smuggle_css() {
        let doc = DesignDoc::empty("Empty");
        let ops = parse_ops(&serde_json::json!([
            { "op": "add", "id": "box", "type": "rect",
              "style": { "fill": "red; background:url(https://example.com/x.png)" } }
        ]))
        .expect("ops");
        let error = doc.apply_ops(&ops).expect_err("css injection");
        assert!(error.to_string().contains("must not contain"), "{error}");
    }

    #[test]
    fn snapshot_lists_nodes_without_dumping_the_document() {
        let doc = hero_doc();
        let snapshot = doc.snapshot_view(DesignView::Tree, &[], READ_BUDGET_BYTES);
        assert_eq!(snapshot["schema"], DESIGN_SCHEMA_V1);
        assert_eq!(snapshot["nodes"].as_array().expect("nodes").len(), 1);
        assert_eq!(snapshot["nodes"][0]["id"], "hero");
        assert_eq!(
            snapshot["nodes"][0]["children"]
                .as_array()
                .expect("kids")
                .len(),
            2
        );
        assert_eq!(snapshot["colorScheme"], "dark");
        assert_eq!(snapshot["nodeCount"], 3);
    }

    #[test]
    fn views_trade_detail_for_bytes() {
        let doc = hero_doc();
        let bytes = |view| {
            serde_json::to_string(&doc.snapshot_view(view, &[], READ_BUDGET_BYTES))
                .expect("json")
                .len()
        };
        let (ids, tree, full) = (
            bytes(DesignView::Ids),
            bytes(DesignView::Tree),
            bytes(DesignView::Full),
        );
        assert!(
            ids < tree && tree < full,
            "ids {ids} tree {tree} full {full}"
        );

        // A named node brings its subtree; an unknown id is reported, not fatal,
        // because failing a read costs a whole turn.
        let only = doc.snapshot_view(
            DesignView::Tree,
            &["hero".to_string(), "ghost".to_string()],
            READ_BUDGET_BYTES,
        );
        assert_eq!(only["nodes"].as_array().expect("nodes").len(), 1);
        assert_eq!(only["missing"][0], "ghost");

        // The full view carries exactly the values set accepts.
        let full = doc.snapshot_view(DesignView::Full, &["title".to_string()], READ_BUDGET_BYTES);
        assert_eq!(full["nodes"][0]["font"]["size"], 48.0);
        assert_eq!(full["nodes"].as_array().expect("nodes").len(), 1);
    }

    #[test]
    fn a_read_budget_omits_rather_than_floods() {
        let ops = parse_ops(&serde_json::json!([
            { "op": "add", "id": "a", "type": "text", "text": "one two three four five six seven eight nine ten eleven twelve" },
            { "op": "add", "id": "b", "type": "text", "text": "one two three four five six seven eight nine ten eleven twelve" },
            { "op": "add", "id": "c", "type": "text", "text": "one two three four five six seven eight nine ten eleven twelve" },
            { "op": "add", "id": "d", "type": "text", "text": "one two three four five six seven eight nine ten eleven twelve" },
            { "op": "add", "id": "e", "type": "text", "text": "one two three four five six seven eight nine ten eleven twelve" },
            { "op": "add", "id": "f", "type": "text", "text": "one two three four five six seven eight nine ten eleven twelve" }
        ]))
        .expect("ops");
        let (doc, _) = DesignDoc::empty("Budget").apply_ops(&ops).expect("apply");
        let tight = doc.snapshot_view(DesignView::Tree, &[], 256);
        assert!(
            tight["omitted"].as_u64().expect("omitted") > 0,
            "a tight budget reports what it left out"
        );
        let bytes = serde_json::to_string(&tight["nodes"]).expect("json").len();
        assert!(
            bytes <= 256,
            "the node list stayed inside the budget, got {bytes}"
        );
        assert_eq!(tight["nodeCount"], 6);
    }

    #[test]
    fn one_nested_add_writes_a_subtree() {
        let doc = hero_doc();
        let nested = serde_json::json!([{
            "op": "add", "id": "features", "type": "frame", "parent": "hero",
            "layout": { "dir": "row", "gap": 16 },
            "children": [
                { "id": "card-fast", "type": "text", "text": "Fast" },
                { "id": "card-cheap", "type": "text", "text": "Cheap" }
            ]
        }]);
        let ops = parse_ops(&nested).expect("ops");
        let (after, applied) = doc.apply_ops(&ops).expect("apply");
        assert_eq!(
            after.nodes.len(),
            6,
            "hero, title, cta, features and two cards"
        );
        for id in ["card-fast", "card-cheap"] {
            assert_eq!(
                after.node(id).expect(id).parent.as_deref(),
                Some("features"),
                "a nested child takes its add as parent"
            );
            assert!(applied.changed.iter().any(|change| change.id == id));
        }

        // The flat spelling of the same subtree is what the nested form replaces.
        let flat = serde_json::json!([
            { "op": "add", "id": "features", "type": "frame", "parent": "hero", "layout": { "dir": "row", "gap": 16 } },
            { "op": "add", "id": "card-fast", "type": "text", "parent": "features", "text": "Fast" },
            { "op": "add", "id": "card-cheap", "type": "text", "parent": "features", "text": "Cheap" }
        ]);
        assert!(
            flat.to_string().len() > nested.to_string().len(),
            "nesting is the cheaper spelling: {} vs {}",
            flat.to_string().len(),
            nested.to_string().len()
        );

        // An instance is a leaf: it paints its master, so it cannot hold children.
        let bad = parse_ops(&serde_json::json!([{
            "op": "add", "id": "cta2", "type": "instance", "parent": "hero",
            "component": "button/primary",
            "children": [{ "id": "extra", "type": "text", "text": "no" }]
        }]))
        .expect("ops");
        assert!(doc.apply_ops(&bad).is_err());
    }

    #[test]
    fn a_delta_read_carries_the_new_values() {
        let before = hero_doc();
        let ops = parse_ops(&serde_json::json!([
            { "op": "set", "id": "title", "props": { "text": "Ship much faster" } },
            { "op": "add", "id": "caption", "type": "text", "parent": "hero", "text": "New" },
            { "op": "remove", "id": "cta" }
        ]))
        .expect("ops");
        let (after, _) = before.apply_ops(&ops).expect("apply");
        let delta = diff_values(&before, &after, 10);
        let changes = delta["changed"].as_array().expect("changed");
        let title = changes
            .iter()
            .find(|change| change["id"] == "title")
            .expect("title moved");
        assert_eq!(title["set"]["text"], "Ship much faster");
        assert!(
            title["set"].get("font").is_none(),
            "a delta names only what moved"
        );
        assert!(changes
            .iter()
            .any(|change| change["id"] == "caption" && change["action"] == "added"));
        assert!(changes
            .iter()
            .any(|change| change["id"] == "cta" && change["action"] == "removed"));

        // The point of a delta: it is smaller than the scene it describes.
        let scene =
            serde_json::to_string(&after.snapshot_view(DesignView::Tree, &[], READ_BUDGET_BYTES))
                .expect("scene");
        let receipt = serde_json::to_string(&delta).expect("delta");
        assert!(
            receipt.len() < scene.len(),
            "delta {} vs scene {}",
            receipt.len(),
            scene.len()
        );
    }

    #[test]
    fn diff_reports_added_updated_and_removed_nodes() {
        let before = hero_doc();
        let ops = parse_ops(&serde_json::json!([
            { "op": "set", "id": "title", "props": { "text": "Ship much faster" } },
            { "op": "remove", "id": "cta" },
            { "op": "add", "id": "caption", "type": "text", "parent": "hero", "text": "New" }
        ]))
        .expect("ops");
        let (after, _) = before.apply_ops(&ops).expect("apply");
        let diff = diff_docs(&before, &after);
        assert!(diff
            .iter()
            .any(|change| change.id == "title" && change.props == vec!["text"]));
        assert!(diff
            .iter()
            .any(|change| change.id == "cta" && change.action == ChangeAction::Removed));
        assert!(diff
            .iter()
            .any(|change| change.id == "caption" && change.action == ChangeAction::Added));
    }

    #[test]
    fn parse_rejects_foreign_schemas_and_oversized_documents() {
        let error =
            DesignDoc::parse(r#"{"schema":"gyro.canvas.v9","nodes":[]}"#).expect_err("schema");
        assert!(error.to_string().contains("schema"), "{error}");
        let mut nodes = Vec::new();
        for index in 0..MAX_DESIGN_NODES + 1 {
            nodes.push(serde_json::json!({ "id": format!("n{index}"), "type": "rect" }));
        }
        let error = DesignDoc::parse(
            &serde_json::json!({ "schema": DESIGN_SCHEMA_V1, "nodes": nodes }).to_string(),
        )
        .expect_err("limit");
        assert!(error.to_string().contains("limit"), "{error}");
    }

    #[test]
    fn document_name_and_theme_switch_are_one_op() {
        let doc = hero_doc();
        let ops = parse_ops(&serde_json::json!([
            { "op": "doc", "colorScheme": "light", "name": "Landing (light)" },
            { "op": "theme", "tokens": { "surface": "#ffffff" }, "replace": true }
        ]))
        .expect("ops");
        let (next, _) = doc.apply_ops(&ops).expect("apply");
        assert_eq!(next.color_scheme, ColorScheme::Light);
        assert_eq!(next.theme.len(), 1, "replace clears the previous palette");
        assert_eq!(next.name, "Landing (light)");
    }

    #[test]
    fn shared_landing_fixture_parses_applies_and_stays_fast() {
        let doc = DesignDoc::parse(include_str!("../tests/fixtures/design/landing.design.json"))
            .expect("fixture parses");
        assert!(doc.nodes.len() >= 8, "fixture covers a real scene");
        let ops_value: Value =
            serde_json::from_str(include_str!("../tests/fixtures/design/landing.ops.json"))
                .expect("fixture ops are JSON");
        let ops = parse_ops(&ops_value).expect("fixture ops parse");
        let started = std::time::Instant::now();
        let (next, applied) = doc.apply_ops(&ops).expect("fixture ops apply");
        let elapsed = started.elapsed();
        println!(
            "design apply: {} ops on {} nodes in {elapsed:?} ({} changed, {} bytes)",
            ops.len(),
            next.nodes.len(),
            applied.changed.len(),
            next.to_json().expect("json").len()
        );
        // The whole point of ops over full documents: a turn-sized batch is
        // cheap. 50 ms leaves room for a slow debug build.
        assert!(
            elapsed.as_millis() < 50,
            "applying {} ops took {elapsed:?}",
            ops.len()
        );
        assert_eq!(next.name, "Landing (patched)");
        assert_eq!(
            next.theme.get("accent").map(String::as_str),
            Some("#7aa2ff")
        );
        assert!(next.node("card-safe-title").is_some());
        assert!(applied
            .changed
            .iter()
            .any(|change| change.id == "card-safe" && change.action == ChangeAction::Added));

        // A read delta names nodes, not the whole scene.
        let diff = diff_docs(&doc, &next);
        assert!(diff.len() <= 8, "{diff:?}");
        assert!(diff.iter().any(|change| change.id == "title"));
        assert!(diff.iter().any(|change| change.id == "__theme"));
        assert!(serde_json::to_string(&diff).expect("diff json").len() < 4_000);

        // What the store writes is exactly what the next apply reads.
        let reparsed = DesignDoc::parse(&next.to_json().expect("serialize")).expect("round trip");
        assert_eq!(reparsed.nodes.len(), next.nodes.len());
        assert_eq!(reparsed.theme, next.theme);
        assert!(reparsed.describe().contains("Landing (patched)"));
    }
}
