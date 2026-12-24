use super::{Error, Node, Result};

#[derive(Debug, PartialEq)]
pub enum Term {
    Match(String, bool),
    Like(String, bool),
    Filter(Filter, bool),
}

#[derive(Debug, PartialEq)]
pub enum Filter {
    Tag(String),
    Kind(String),
    Completed,
    Inbox,
    Template,
    Board,
    Note,
    File,
    Date,
    Repeat,
    Range(String, String),
}

fn day(value: &str) -> bool {
    value.len() == 10
        && value.bytes().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                c == b'-'
            } else {
                c.is_ascii_digit()
            }
        })
}

impl Filter {
    fn parse(word: &str) -> Option<Self> {
        let word = word.to_ascii_lowercase();
        Some(match word.as_str() {
            "is:inbox" => Self::Inbox,
            "is:completed" => Self::Completed,
            "is:template" => Self::Template,
            "is:board" => Self::Board,
            "is:todo" | "is:heading" | "is:heading2" | "is:heading3" | "is:code" | "is:number"
            | "is:ai" | "is:quote" | "is:paragraph" | "is:divider" | "is:bullet" => {
                Self::Kind(word[3..].to_owned())
            }
            "has:note" => Self::Note,
            "has:file" => Self::File,
            "has:date" => Self::Date,
            "has:repeat" => Self::Repeat,
            _ => {
                let range = word.strip_prefix("date:")?;
                let (from, to) = range.split_once("..").unwrap_or((range, range));
                if (!from.is_empty() && !day(from))
                    || (!to.is_empty() && !day(to))
                    || (from.is_empty() && to.is_empty())
                {
                    return None;
                }
                Self::Range(from.into(), to.into())
            }
        })
    }

    pub fn matches(&self, n: &Node) -> bool {
        match self {
            Self::Tag(tag) => contains_tag(&n.content, tag) || contains_tag(&n.note, tag),
            Self::Inbox => n.inbox,
            Self::Completed => n.is_completed,
            Self::Template => n.meta.template,
            Self::Board => n.layout == "board",
            Self::Kind(kind) => {
                n.meta.kind == *kind
                    || (kind == "heading"
                        && matches!(n.meta.kind.as_str(), "heading2" | "heading3"))
            }
            Self::Note => !n.note.trim().is_empty(),
            Self::File => n.attachment_count > 0,
            Self::Date => !n.meta.date.is_empty(),
            Self::Repeat => !n.meta.repeat.is_empty(),
            Self::Range(from, to) => {
                !n.meta.date.is_empty()
                    && n.meta.date >= *from
                    && (to.is_empty() || n.meta.date <= *to)
            }
        }
    }
}

fn tag_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-')
}

// Keep the endpoints in sync with the inline tag tokenizer. A time like
// @10:30 is one tag, so filtering by @10 must not also return @10:30.
fn tag_len(token: &str) -> usize {
    let mut tail = token[1..].trim_start_matches(tag_char);
    if tail.len() == token.len() - 1 {
        return 0;
    }
    if token.starts_with('@') {
        for _ in 0..2 {
            let Some(rest) = tail.strip_prefix([':', '：']) else {
                break;
            };
            if !matches!(rest.as_bytes(), [b'0'..=b'9', b'0'..=b'9', ..]) {
                break;
            }
            tail = &rest[2..];
        }
    }
    token.len() - tail.len()
}

fn inside_email(prefix: &str, token: &str) -> bool {
    if !token.starts_with('@')
        || !prefix.ends_with(|c: char| c.is_ascii_alphanumeric() || "_.%+-".contains(c))
    {
        return false;
    }
    let Some((host, suffix)) = token[1..].split_once('.') else {
        return false;
    };
    !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        && suffix.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
}

pub fn contains_tag(text: &str, tag: &str) -> bool {
    let text = text.to_lowercase();
    text.split(|c: char| c.is_whitespace() || "<>\"'，。；！？、（）".contains(c))
        .any(|word| {
            // Fragments and path components are part of the URL.
            let word = word.split("https://").next().unwrap_or_default();
            let word = word.split("http://").next().unwrap_or_default();
            word.match_indices(tag).any(|(at, _)| {
                let token = &word[at..];
                !inside_email(&word[..at], token) && tag_len(token) == tag.len()
            })
        })
}

pub fn nested_parts(query: &str) -> Result<Option<(&str, &str)>> {
    if query.contains('\0') || query.len() > 4096 {
        return Err(Error::Invalid("无效的搜索内容"));
    }
    let mut quote = false;
    let mut token_start = true;
    let mut separator = None;
    let mut chars = query.char_indices().peekable();
    while let Some((index, c)) = chars.next() {
        if quote {
            if c == '"' && chars.next_if(|(_, next)| *next == '"').is_none() {
                quote = false;
                token_start = true;
            }
            continue;
        }
        if c == '"' && token_start {
            quote = true;
        } else if c == '>'
            && query[..index]
                .chars()
                .next_back()
                .is_none_or(char::is_whitespace)
            && chars.peek().is_none_or(|(_, next)| next.is_whitespace())
        {
            if separator.is_some() {
                return Err(Error::Invalid("嵌套搜索支持一个 > 分隔符"));
            }
            separator = Some(index);
        }
        token_start = c.is_whitespace() || (c == '-' && token_start);
    }
    Ok(separator.map(|index| (query[..index].trim(), query[index + 1..].trim())))
}

pub fn parse(query: &str) -> Result<Vec<Term>> {
    if query.contains('\0') || query.len() > 4096 {
        return Err(Error::Invalid("无效的搜索内容"));
    }
    let mut chars = query.chars().peekable();
    let mut terms = Vec::new();
    while let Some(mut first) = chars.next() {
        if first.is_whitespace() {
            continue;
        }
        if terms.len() >= 64 {
            return Err(Error::Invalid("搜索条件过多"));
        }
        let exclude = first == '-' && chars.peek().is_some_and(|c| !c.is_whitespace());
        if exclude {
            first = chars.next().unwrap();
        }
        let quoted = first == '"';
        let mut word = String::new();
        if quoted {
            while let Some(c) = chars.next() {
                if c == '"' && chars.next_if_eq(&'"').is_none() {
                    break;
                }
                word.push(c);
            }
        } else {
            word.push(first);
            while let Some(c) = chars.next_if(|c| !c.is_whitespace()) {
                word.push(c);
            }
        }
        if word.is_empty() {
            continue;
        }
        if !quoted && let Some(filter) = Filter::parse(&word) {
            terms.push(Term::Filter(filter, exclude));
            continue;
        }
        // Use the normal FTS/LIKE route for candidates, then disambiguate
        // complete tags and mentions from longer tokens with the same prefix.
        if !quoted && word.starts_with(['#', '@']) && word.len() > 1 && tag_len(&word) == word.len()
        {
            terms.push(Term::Filter(Filter::Tag(word.to_lowercase()), exclude));
            // Excluding #项目 must still return #项目组.
            if exclude {
                continue;
            }
        }
        terms.push(match word.as_str() {
            _ if word.chars().count() >= 3 => {
                Term::Match(format!("\"{}\"", word.replace('"', "\"\"")), exclude)
            }
            _ => Term::Like(
                format!(
                    "%{}%",
                    word.replace('\\', "\\\\")
                        .replace('%', "\\%")
                        .replace('_', "\\_")
                ),
                exclude,
            ),
        });
    }
    Ok(terms)
}

#[test]
fn routes_unicode_and_quotes() {
    use Term::{Like, Match};
    assert_eq!(
        parse(" 中文 搜索词 a\"b \"%_\" \"短 语\" -is:completed").unwrap(),
        vec![
            Like("%中文%".into(), false),
            Match("\"搜索词\"".into(), false),
            Match("\"a\"\"b\"".into(), false),
            Like("%\\%\\_%".into(), false),
            Match("\"短 语\"".into(), false),
            Term::Filter(Filter::Completed, true)
        ]
    );
}

#[test]
fn nested_search_skips_quoted_and_attached_separators() {
    assert_eq!(
        nested_parts(r#""阶段 A > 阶段 B" > @小林"#).unwrap(),
        Some((r#""阶段 A > 阶段 B""#, "@小林"))
    );
    assert_eq!(nested_parts("x>y").unwrap(), None);
    assert!(nested_parts("a > b > c").is_err());
}

#[test]
fn tag_boundaries_for_urls_mail_and_times() {
    assert!(!contains_tag("https://example.org/@小林#事务", "#事务"));
    assert!(!contains_tag("https://example.org/@小林", "@小林"));
    assert!(!contains_tag("姓名 user@example.org", "@example"));
    assert!(contains_tag("user@example.org @EXAMPLE", "@example"));
    assert!(contains_tag("https://example.org/#忽略，#重要", "#重要"));
    assert!(!contains_tag("@10:30", "@10"));
    assert!(!contains_tag("@10:30:15", "@10:30"));
    assert!(contains_tag("时间@10:30 @会议室-A", "@10:30"));
    assert!(contains_tag("地点@会议室-A", "@会议室-a"));
    assert!(matches!(
        parse("@10:30").unwrap()[0],
        Term::Filter(Filter::Tag(_), false)
    ));
}
