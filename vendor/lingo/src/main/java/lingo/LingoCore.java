package lingo;

import java.io.IOException;
import java.io.Reader;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.BiConsumer;
import java.util.function.Supplier;
import org.carrot2.clustering.Document;
import org.carrot2.clustering.lingo.LingoClusteringAlgorithm;
import org.carrot2.language.LabelFilter;
import org.carrot2.language.LanguageComponents;
import org.carrot2.language.Stemmer;
import org.carrot2.language.StopwordFilter;
import org.carrot2.language.Tokenizer;
import org.carrot2.text.preprocessing.LabelFormatter;
import org.carrot2.util.MutableCharArray;

/**
 * The one clustering entry of the artifact: pre-tokenized documents in, clusters out. Terms are separated by a space and
 * a `|` term is a sentence boundary; the tokenizer, stemmer, stop-word and label filters and the label formatter are
 * fixed here so that nothing of Carrot2's language discovery is reached.
 */
public final class LingoCore {
  /** One cluster: its first label and the indexes of its documents, ascending. */
  public record Cluster(String label, int[] members) {}

  private record Doc(int index, String text) implements Document {
    public void visitFields(BiConsumer<String, String> sink) {
      sink.accept("title", text);
    }
  }

  private static final class PreTokenized implements Tokenizer {
    private String[] parts;
    private int at;

    public void reset(Reader reader) throws IOException {
      StringBuilder all = new StringBuilder();
      char[] buffer = new char[256];
      for (int n; (n = reader.read(buffer)) != -1;) all.append(buffer, 0, n);
      parts = all.length() == 0 ? new String[0] : all.toString().split(" ");
      at = -1;
    }

    public short nextToken() {
      if (++at >= parts.length) return TT_EOF;
      return parts[at].equals("|") ? (short) (TT_PUNCTUATION | TF_SEPARATOR_SENTENCE) : TT_TERM;
    }

    public void setTermBuffer(MutableCharArray buffer) {
      buffer.reset(parts[at]);
    }
  }

  private static final LanguageComponents LANGUAGE = new LanguageComponents("pre-tokenized", Map.of(
      Tokenizer.class, (Supplier<Tokenizer>) PreTokenized::new,
      Stemmer.class, (Supplier<Stemmer>) () -> word -> null,
      StopwordFilter.class, (Supplier<StopwordFilter>) () -> word -> true,
      LabelFilter.class, (Supplier<LabelFilter>) () -> label -> true,
      LabelFormatter.class, (Supplier<LabelFormatter>) () -> (words, stops) -> {
        StringBuilder label = new StringBuilder();
        for (char[] word : words) {
          if (label.length() > 0) label.append(' ');
          label.append(word);
        }
        return label.toString();
      }));

  private LingoCore() {}

  /** Default Lingo (default NMF) over `documents`, clusters in the order the algorithm returns them; clusters without a document are left out. */
  public static List<Cluster> cluster(String[] documents) {
    List<Doc> docs = new ArrayList<>();
    for (int i = 0; i < documents.length; i++) docs.add(new Doc(i, documents[i]));
    List<Cluster> out = new ArrayList<>();
    for (var cluster : new LingoClusteringAlgorithm().cluster(docs.stream(), LANGUAGE)) {
      int[] members = cluster.getDocuments().stream().mapToInt(Doc::index).sorted().toArray();
      if (members.length > 0) out.add(new Cluster(cluster.getLabels().getFirst(), members));
    }
    return out;
  }
}
